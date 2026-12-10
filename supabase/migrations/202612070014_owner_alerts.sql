create table bakery.owner_alert_preferences (
  workspace uuid not null references public.workspaces,
  actor uuid not null references auth.users,
  events text[] not null default array['paid','pickup_changed','canceled'],
  updated_at timestamptz not null default clock_timestamp(),
  primary key(workspace,actor)
);
create table bakery.owner_alert_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace uuid not null references public.workspaces,
  reference uuid not null references bakery.orders,
  actor uuid not null references auth.users,
  kind text not null check (kind in ('paid','pickup_changed','canceled')),
  revision_key text not null,
  status text not null default 'pending' check (status in ('pending','sending','push_accepted','email_accepted','skipped','review')),
  lease uuid,
  lease_until timestamptz,
  provider_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique(workspace,reference,actor,kind,revision_key)
);
create table bakery.owner_alert_device_results (
  workspace uuid not null,
  job uuid not null references bakery.owner_alert_jobs(id),
  endpoint_hash text not null,
  status text not null check (status in ('accepted','unavailable','uncertain')),
  primary key(workspace,job,endpoint_hash)
);
create index owner_alert_pending on bakery.owner_alert_jobs(workspace,created_at) where status in ('pending','sending');

alter table bakery.owner_alert_preferences enable row level security;
alter table bakery.owner_alert_jobs enable row level security;
alter table bakery.owner_alert_device_results enable row level security;
revoke all on bakery.owner_alert_preferences,bakery.owner_alert_jobs,bakery.owner_alert_device_results from public,anon,authenticated;
grant select,insert,update on bakery.owner_alert_preferences,bakery.owner_alert_jobs to service_role;
grant select,insert on bakery.owner_alert_device_results to service_role;

create function public.bakery_owner_alert_preferences(p_workspace uuid,p_actor uuid,p_events text[] default null)
returns text[] language plpgsql set search_path = '' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  if p_events is not null then
    if not p_events<@array['paid','pickup_changed','canceled']::text[]
      then raise exception 'Unknown owner alert preference' using errcode='23514'; end if;
    insert into bakery.owner_alert_preferences(workspace,actor,events) values(p_workspace,p_actor,p_events)
      on conflict(workspace,actor) do update set events=excluded.events,updated_at=clock_timestamp();
  end if;
  return coalesce((select events from bakery.owner_alert_preferences where workspace=p_workspace and actor=p_actor),
    array['paid','pickup_changed','canceled']::text[]);
end;
$$;

create function bakery.enqueue_owner_alert(o bakery.orders,p_kind text,p_version text)
returns void language sql set search_path = '' as $$
  insert into bakery.owner_alert_jobs(workspace,reference,actor,kind,revision_key)
    select o.workspace,o.id,m.user_id,p_kind,p_version from public.workspace_members m
      left join bakery.owner_alert_preferences p on p.workspace=m.workspace_id and p.actor=m.user_id
    where m.workspace_id=o.workspace and p_kind=any(coalesce(p.events,array['paid','pickup_changed','canceled']::text[]))
    on conflict(workspace,reference,actor,kind,revision_key) do nothing;
$$;

create function bakery.track_owner_order_alerts()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.test then return new; end if;
  if new.status='paid' and new.cancelled_at is null and new.picked_up_at is null and
    (tg_op='INSERT' or old.status is distinct from new.status and old.status<>'refunded') then
    perform bakery.enqueue_owner_alert(new,'paid','initial');
  end if;
  if tg_op='UPDATE' then
    if new.cancelled_at is not null and old.cancelled_at is null then
      perform bakery.enqueue_owner_alert(new,'canceled','canceled');
    elsif new.pickup_at<>old.pickup_at and new.status='paid' and new.picked_up_at is null then
      perform bakery.enqueue_owner_alert(new,'pickup_changed',new.pickup_at::text || '/' || coalesce(new.square_order_version,0)::text);
    end if;
  end if;
  return new;
end;
$$;
create trigger track_owner_order_alerts after insert or update of status,pickup_at,cancelled_at on bakery.orders
  for each row execute function bakery.track_owner_order_alerts();

create function public.bakery_claim_owner_alert(p_workspace uuid,p_allowed uuid[],p_since timestamptz)
returns jsonb language plpgsql set search_path = '' as $$
declare job bakery.owner_alert_jobs;
begin
  update bakery.owner_alert_jobs set status='review',lease=null,lease_until=null,updated_at=clock_timestamp()
    where workspace=p_workspace and status='sending' and lease_until<=clock_timestamp();
  with next as (
    select q.id from bakery.owner_alert_jobs q
    join bakery.orders o on o.workspace=q.workspace and o.id=q.reference
    join public.workspace_members m on m.workspace_id=q.workspace and m.user_id=q.actor
    left join bakery.owner_alert_preferences p on p.workspace=q.workspace and p.actor=q.actor
    where q.workspace=p_workspace and q.status='pending' and q.actor=any(p_allowed) and q.created_at>=p_since
      and q.created_at>now()-interval '12 hours' and not o.test and q.kind=any(coalesce(p.events,array['paid','pickup_changed','canceled']::text[]))
      and (q.kind='canceled' and o.cancelled_at is not null or
        q.kind<>'canceled' and o.status='paid' and o.cancelled_at is null and o.picked_up_at is null)
    order by q.created_at,q.id limit 1 for update of q skip locked
  )
  update bakery.owner_alert_jobs q set status='sending',lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds',
    updated_at=clock_timestamp() from next where q.id=next.id returning q.* into job;
  if not found then return null; end if;
  return jsonb_build_object('id',job.id,'order',job.reference,'actor',job.actor,'kind',job.kind,'lease',job.lease,
    'devices',coalesce((
      select jsonb_agg(d.subscription) from (select subscription from bakery.push_devices
        where workspace=p_workspace and actor=job.actor order by updated_at desc limit 8) d
    ),'[]'::jsonb));
end;
$$;

create function public.bakery_finish_owner_alert(
  p_workspace uuid,p_id uuid,p_lease uuid,p_status text,p_provider uuid,p_devices jsonb
)
returns boolean language plpgsql set search_path = '' as $$
begin
  if p_status not in ('push_accepted','email_accepted','skipped','review')
    then raise exception 'Unknown alert delivery outcome' using errcode='23514'; end if;
  update bakery.owner_alert_jobs set status=p_status,provider_id=p_provider,
    lease=null,lease_until=null,updated_at=clock_timestamp()
    where workspace=p_workspace and id=p_id and status='sending' and lease=p_lease;
  if not found then return false; end if;
  insert into bakery.owner_alert_device_results(workspace,job,endpoint_hash,status)
    select p_workspace,p_id,d->>'hash',d->>'status' from jsonb_array_elements(p_devices) d on conflict do nothing;
  return true;
end;
$$;

revoke all on function public.bakery_owner_alert_preferences(uuid,uuid,text[]),
  public.bakery_claim_owner_alert(uuid,uuid[],timestamptz),public.bakery_finish_owner_alert(uuid,uuid,uuid,text,uuid,jsonb),
  bakery.enqueue_owner_alert(bakery.orders,text,text),bakery.track_owner_order_alerts() from public,anon,authenticated;
grant execute on function public.bakery_owner_alert_preferences(uuid,uuid,text[]),
  public.bakery_claim_owner_alert(uuid,uuid[],timestamptz),public.bakery_finish_owner_alert(uuid,uuid,uuid,text,uuid,jsonb),
  bakery.enqueue_owner_alert(bakery.orders,text,text),bakery.track_owner_order_alerts() to service_role;
