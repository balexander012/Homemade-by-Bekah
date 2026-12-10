create table bakery.sms_contacts (
  workspace uuid not null references public.workspaces,
  phone text not null check(phone ~ '^\+1[2-9][0-9]{9}$'),
  status text not null check(status in ('pending','confirmed','stopped')),
  requested_at timestamptz not null,
  confirmed_at timestamptz,
  stopped_at timestamptz,
  primary key(workspace,phone)
);
create table bakery.sms_consent_events (
  workspace uuid not null references public.workspaces,
  id text not null,
  phone text not null,
  event text not null check(event in ('request','confirmed','stopped','help')),
  origin text not null,
  disclosure text not null,
  occurred_at timestamptz not null default clock_timestamp(),
  primary key(workspace,id)
);
create table bakery.sms_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace uuid not null references public.workspaces,
  window_id uuid not null references bakery.windows,
  phone text not null,
  kind text not null check(kind in ('open','closing')),
  window_revision integer not null,
  send_after timestamptz not null,
  status text not null default 'pending' check(status in ('pending','sending','accepted','delivered','failed','canceled','review')),
  provider_sid text,
  lease uuid,
  lease_until timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique(workspace,window_id,phone,kind),
  unique(workspace,provider_sid)
);
create index due_bakery_sms on bakery.sms_jobs(workspace,send_after) where status in ('pending','sending');

alter table bakery.sms_contacts enable row level security;
alter table bakery.sms_consent_events enable row level security;
alter table bakery.sms_jobs enable row level security;
revoke all on bakery.sms_contacts,bakery.sms_consent_events,bakery.sms_jobs from public,anon,authenticated;
grant select,insert,update on bakery.sms_contacts,bakery.sms_jobs to service_role;
grant select,insert on bakery.sms_consent_events to service_role;

create function public.bakery_request_sms_consent(p_workspace uuid,p_phone text,p_origin text,p_disclosure text)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text,603));
  if (select count(*) from bakery.sms_consent_events where workspace=p_workspace and event='request'
    and occurred_at>now()-interval '1 hour')>=25 then return false; end if;
  insert into bakery.sms_contacts as c(workspace,phone,status,requested_at)
    values(p_workspace,p_phone,'pending',clock_timestamp())
    on conflict(workspace,phone) do update set status='pending',requested_at=clock_timestamp()
      where c.status='stopped' or c.status='pending' and c.requested_at<now()-interval '1 hour';
  if not found then return false; end if;
  insert into bakery.sms_consent_events(workspace,id,phone,event,origin,disclosure)
    values(p_workspace,gen_random_uuid()::text,p_phone,'request',p_origin,p_disclosure);
  return true;
end;
$$;

create function public.bakery_apply_sms_keyword(p_workspace uuid,p_phone text,p_event text,p_message text)
returns boolean language plpgsql set search_path = '' as $$
declare accepted text;
begin
  if p_message='STOP' then accepted:='stopped';
  elsif p_message='HELP' then accepted:='help';
  elsif p_message='START' and exists(select 1 from bakery.sms_contacts where workspace=p_workspace and phone=p_phone
    and status='pending' and requested_at>now()-interval '72 hours') then accepted:='confirmed';
  else return false;
  end if;
  insert into bakery.sms_consent_events(workspace,id,phone,event,origin,disclosure)
    values(p_workspace,p_event,p_phone,accepted,'Twilio','sms-order-alerts-v1') on conflict do nothing;
  if not found then return false; end if;
  if accepted='stopped' then
    insert into bakery.sms_contacts as c(workspace,phone,status,requested_at,stopped_at)
      values(p_workspace,p_phone,'stopped',clock_timestamp(),clock_timestamp())
      on conflict(workspace,phone) do update set status='stopped',stopped_at=clock_timestamp();
    update bakery.sms_jobs set status='canceled' where workspace=p_workspace and phone=p_phone and status='pending';
  elsif accepted='confirmed' then
    update bakery.sms_contacts set status='confirmed',confirmed_at=clock_timestamp()
      where workspace=p_workspace and phone=p_phone and status='pending';
  end if;
  return true;
end;
$$;

create function public.bakery_schedule_window_sms(p_workspace uuid,p_actor uuid,p_window uuid,p_kind text,p_when timestamptz)
returns integer language plpgsql set search_path = '' as $$
declare target bakery.windows; recipients int;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into target from bakery.windows where workspace=p_workspace and id=p_window for update;
  if not found or target.state<>'open' or p_when>=target.closes_at or p_when<target.opens_at
    or p_kind not in ('open','closing')
    then raise exception 'Choose an open window and a time before ordering closes' using errcode='23514'; end if;
  insert into bakery.sms_jobs(workspace,window_id,phone,kind,window_revision,send_after)
    select p_workspace,p_window,phone,p_kind,target.revision,p_when from bakery.sms_contacts where workspace=p_workspace and status='confirmed'
    on conflict(workspace,window_id,phone,kind) do nothing;
  get diagnostics recipients = row_count;
  return recipients;
end;
$$;

create function public.bakery_claim_window_sms(p_workspace uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare job bakery.sms_jobs;
begin
  update bakery.sms_jobs set status='review',lease=null,lease_until=null
    where workspace=p_workspace and status='sending' and lease_until<=clock_timestamp();
  update bakery.sms_jobs q set status='canceled'
    from bakery.windows w where q.workspace=p_workspace and w.id=q.window_id and w.workspace=p_workspace
      and q.status='pending' and (w.state<>'open' or w.closes_at<=clock_timestamp() or q.window_revision<>w.revision);
  with next as (
    select q.id from bakery.sms_jobs q join bakery.sms_contacts c on c.workspace=q.workspace and c.phone=q.phone
      join bakery.windows w on w.id=q.window_id and w.workspace=q.workspace
    where q.workspace=p_workspace and q.status='pending' and c.status='confirmed'
      and q.send_after<=clock_timestamp() and w.revision=q.window_revision and w.state='open'
      and w.opens_at<=clock_timestamp() and w.closes_at>clock_timestamp()
    order by q.send_after,q.id limit 1 for update of q skip locked
  )
  update bakery.sms_jobs q set status='sending',lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds'
    from next where q.id=next.id returning q.* into job;
  if not found then return null; end if;
  return jsonb_build_object('id',job.id,'lease',job.lease,'phone',job.phone,'kind',job.kind,'window',job.window_id);
end;
$$;

create function public.bakery_finish_window_sms(p_workspace uuid,p_id uuid,p_lease uuid,p_state text,p_sid text)
returns boolean language plpgsql set search_path = '' as $$
begin
  if p_state not in ('accepted','failed','canceled','review') then
    raise exception 'Unknown SMS result' using errcode='23514'; end if;
  update bakery.sms_jobs set status=p_state,provider_sid=p_sid,lease=null,lease_until=null
    where workspace=p_workspace and id=p_id and lease=p_lease and status='sending';
  return found;
end;
$$;

create function public.bakery_record_sms_receipt(p_workspace uuid,p_job uuid,p_sid text,p_state text)
returns boolean language plpgsql set search_path = '' as $$
begin
  if p_state not in ('accepted','delivered','failed') then return false; end if;
  update bakery.sms_jobs set status=p_state,provider_sid=p_sid,lease=null,lease_until=null
    where workspace=p_workspace and id=p_job and (provider_sid is null or provider_sid=p_sid)
      and (status in ('sending','accepted','review') or status='failed' and p_state='delivered');
  return found;
end;
$$;

revoke all on function public.bakery_request_sms_consent(uuid,text,text,text),public.bakery_apply_sms_keyword(uuid,text,text,text),
  public.bakery_schedule_window_sms(uuid,uuid,uuid,text,timestamptz),public.bakery_claim_window_sms(uuid),
  public.bakery_finish_window_sms(uuid,uuid,uuid,text,text),public.bakery_record_sms_receipt(uuid,uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.bakery_request_sms_consent(uuid,text,text,text),public.bakery_apply_sms_keyword(uuid,text,text,text),
  public.bakery_schedule_window_sms(uuid,uuid,uuid,text,timestamptz),public.bakery_claim_window_sms(uuid),
  public.bakery_finish_window_sms(uuid,uuid,uuid,text,text),public.bakery_record_sms_receipt(uuid,uuid,text,text)
  to service_role;
