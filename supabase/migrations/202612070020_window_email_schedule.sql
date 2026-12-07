alter table bakery.outbox drop constraint if exists outbox_kind_check;
alter table bakery.outbox add constraint outbox_kind_check check (kind in ('paid_order','orders_open','orders_closing'));
alter table bakery.outbox add column send_after timestamptz;
alter table bakery.outbox add column window_revision integer;

create or replace function public.bakery_pending_jobs(p_workspace uuid,p_paid boolean default true,p_broadcast boolean default true)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(q) order by coalesce(q.send_after,q.created_at)),'[]'::jsonb)
  from (select * from bakery.outbox where workspace=p_workspace and
    ((kind='paid_order' and p_paid) or (kind in ('orders_open','orders_closing') and p_broadcast))
    and (send_after is null or send_after<=now())
    and (status in ('pending','failed') or (status='sending' and updated_at<now()-interval '2 minutes'))
    order by updated_at limit 20) q;
$$;

create or replace function public.bakery_job_step(p_workspace uuid,p_id uuid,p_expected text,p_next text,p_provider text default null)
returns boolean language plpgsql set search_path = '' as $$
begin
  update bakery.outbox set status=p_next,provider_id=case when kind in ('orders_open','orders_closing')
    and p_next='failed' then null else coalesce(p_provider,provider_id) end,updated_at=clock_timestamp()
    where workspace=p_workspace and id=p_id and status=p_expected;
  return found;
end;
$$;

create function public.bakery_schedule_window_email(p_workspace uuid,p_actor uuid,p_window uuid,p_kind text,p_when timestamptz)
returns boolean language plpgsql set search_path = '' as $$
declare w bakery.windows;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into w from bakery.windows where workspace=p_workspace and id=p_window for update;
  if not found or w.state<>'open' or p_when<clock_timestamp() or p_when<w.opens_at or p_when>=w.closes_at or
     p_kind not in ('orders_open','orders_closing')
    then raise exception 'Choose a future send time during this open window' using errcode='23514'; end if;
  insert into bakery.outbox as q(workspace,kind,reference,send_after,window_revision)
    values(p_workspace,p_kind,p_window,p_when,w.revision)
    on conflict(workspace,kind,reference) do update set send_after=excluded.send_after,
      window_revision=excluded.window_revision,updated_at=clock_timestamp()
    where q.status='pending' and q.provider_id is null;
  return found;
end;
$$;

create function public.bakery_scheduled_window_email(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('window',reference,'kind',kind,'sendAt',send_after,'state',status)
    order by send_after),'[]'::jsonb)
  from bakery.outbox where workspace=p_workspace and kind in ('orders_open','orders_closing') and send_after is not null;
$$;
revoke all on function public.bakery_schedule_window_email(uuid,uuid,uuid,text,timestamptz),
  public.bakery_scheduled_window_email(uuid) from public,anon,authenticated;
grant execute on function public.bakery_schedule_window_email(uuid,uuid,uuid,text,timestamptz),
  public.bakery_scheduled_window_email(uuid) to service_role;
