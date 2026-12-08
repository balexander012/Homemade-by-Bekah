create table bakery.square_webhook_receipts (
  workspace uuid not null references public.workspaces,
  environment text not null check (environment in ('sandbox','production')),
  event_id text not null check (length(event_id) between 1 and 100),
  received_at timestamptz not null default clock_timestamp(),
  primary key (workspace,environment,event_id)
);

create table bakery.square_work (
  workspace uuid not null references public.workspaces,
  environment text not null check (environment in ('sandbox','production')),
  kind text not null check (kind in ('payment','order')),
  reference text not null check (reference ~ '^[a-zA-Z0-9_-]{1,100}$'),
  status text not null default 'queued' check (status in ('queued','running','done','needs_review')),
  requested_version bigint not null default 1,
  claimed_version bigint,
  lease uuid,
  lease_until timestamptz,
  attempts integer not null default 0,
  available_at timestamptz not null default clock_timestamp(),
  reason text check (reason in ('unlinked','provider_unavailable','invalid_provider_record','order_conflict')),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (workspace,environment,kind,reference)
);

create index square_work_ready on bakery.square_work(workspace,environment,available_at)
  where status in ('queued','running');

alter table bakery.square_webhook_receipts enable row level security;
alter table bakery.square_work enable row level security;
revoke all on bakery.square_webhook_receipts,bakery.square_work from public,anon,authenticated;
grant select,insert on bakery.square_webhook_receipts to service_role;
grant select,insert,update on bakery.square_work to service_role;

create function public.bakery_queue_square_work(
  p_workspace uuid,p_environment text,p_kind text,p_reference text,p_event text,p_recheck boolean default false
)
returns text language plpgsql set search_path = '' as $$
begin
  if p_event is not null then
    insert into bakery.square_webhook_receipts(workspace,environment,event_id)
      values (p_workspace,p_environment,p_event) on conflict do nothing;
    if not found then return 'replayed'; end if;
  end if;
  insert into bakery.square_work as q(workspace,environment,kind,reference)
    values (p_workspace,p_environment,p_kind,p_reference)
    on conflict (workspace,environment,kind,reference) do update set
      requested_version=q.requested_version+1,
      status=case when q.status='running' then 'running' else 'queued' end,
      attempts=case when q.status='running' then q.attempts else 0 end,
      available_at=clock_timestamp(),
      reason=null, updated_at=clock_timestamp()
    where p_event is not null or (p_recheck and q.status='done');
  return case when found then 'queued' else 'recorded' end;
end;
$$;

create function public.bakery_claim_square_work(p_workspace uuid,p_environment text)
returns jsonb language sql set search_path = '' as $$
  with next as (
    select kind,reference from bakery.square_work
    where workspace=p_workspace and environment=p_environment
      and ((status='queued' and available_at<=clock_timestamp()) or (status='running' and lease_until<=clock_timestamp()))
    order by available_at,kind,reference limit 1 for update skip locked
  )
  update bakery.square_work as q
    set status='running',claimed_version=q.requested_version,lease=gen_random_uuid(),
        lease_until=clock_timestamp()+interval '90 seconds',
        attempts=q.attempts+1,updated_at=clock_timestamp()
    from next where q.workspace=p_workspace and q.environment=p_environment
      and q.kind=next.kind and q.reference=next.reference
    returning jsonb_build_object('kind',q.kind,'reference',q.reference,'lease',q.lease,'attempts',q.attempts);
$$;

create function public.bakery_finish_square_work(
  p_workspace uuid,p_environment text,p_kind text,p_reference text,p_lease uuid,p_outcome text,p_reason text
)
returns boolean language plpgsql set search_path = '' as $$
begin
  if p_outcome not in ('done','retry','needs_review') then
    raise exception 'Invalid Square reconciliation outcome' using errcode='23514';
  end if;
  update bakery.square_work as q set
    status=case when q.requested_version<>q.claimed_version then 'queued'
                when p_outcome='retry' and q.attempts<8 then 'queued'
                when p_outcome='retry' then 'needs_review' else p_outcome end,
    attempts=case when q.requested_version<>q.claimed_version then 0 else q.attempts end,
    available_at=case when q.requested_version=q.claimed_version and p_outcome='retry' then
      clock_timestamp()+make_interval(secs=>greatest(15,least(3600,15*(2 ^ least(q.attempts-1,8))::int)))
      else clock_timestamp() end,
    reason=case when q.requested_version<>q.claimed_version then null else p_reason end,
    lease=null, lease_until=null, claimed_version=null, updated_at=clock_timestamp()
  where q.workspace=p_workspace and q.environment=p_environment and q.kind=p_kind and q.reference=p_reference
    and q.status='running' and q.lease=p_lease;
  return found;
end;
$$;

revoke all on function public.bakery_queue_square_work(uuid,text,text,text,text,boolean),
  public.bakery_claim_square_work(uuid,text),public.bakery_finish_square_work(uuid,text,text,text,uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.bakery_queue_square_work(uuid,text,text,text,text,boolean),
  public.bakery_claim_square_work(uuid,text),public.bakery_finish_square_work(uuid,text,text,text,uuid,text,text)
  to service_role;

create function public.bakery_square_sync_status(p_workspace uuid,p_environment text)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'checkedThrough',(select checked_through from bakery.reconcile_checkpoints where workspace=p_workspace),
    'lastWebhookAt',(select max(received_at) from bakery.square_webhook_receipts
      where workspace=p_workspace and environment=p_environment),
    'pending',(select count(*) from bakery.square_work
      where workspace=p_workspace and environment=p_environment and status in ('queued','running')),
    'issues',coalesce((
      select jsonb_agg(jsonb_build_object('kind',q.kind,'reference',q.reference,'reason',q.reason,
        'updatedAt',q.updated_at,'needsReview',q.status='needs_review') order by q.updated_at desc)
      from (select * from bakery.square_work where workspace=p_workspace and environment=p_environment
        and reason is not null and status in ('queued','needs_review') order by updated_at desc limit 25) q
    ),'[]'::jsonb)
  );
$$;

create function public.bakery_retry_square_work(p_workspace uuid,p_environment text,p_kind text,p_reference text)
returns boolean language plpgsql set search_path = '' as $$
begin
  update bakery.square_work set status='queued',attempts=0,available_at=clock_timestamp(),
    reason=null,updated_at=clock_timestamp()
  where workspace=p_workspace and environment=p_environment and kind=p_kind and reference=p_reference
    and reason is not null and status in ('queued','needs_review');
  return found;
end;
$$;

revoke all on function public.bakery_square_sync_status(uuid,text),public.bakery_retry_square_work(uuid,text,text,text)
  from public,anon,authenticated;
grant execute on function public.bakery_square_sync_status(uuid,text),public.bakery_retry_square_work(uuid,text,text,text)
  to service_role;
