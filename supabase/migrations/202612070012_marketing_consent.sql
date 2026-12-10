create table bakery.marketing_contacts (
  workspace uuid not null references public.workspaces,
  email text not null,
  status text not null check (status in ('pending','confirmed','unsubscribed')),
  requested_at timestamptz not null default clock_timestamp(),
  confirmed_at timestamptz,
  provider_synced_at timestamptz,
  primary key(workspace,email)
);

create table bakery.marketing_consent_events (
  workspace uuid not null references public.workspaces,
  id text not null,
  email text not null,
  event text not null check (event in ('request','confirm','unsubscribe','provider_opt_out')),
  policy_version text not null,
  origin text not null,
  occurred_at timestamptz not null default clock_timestamp(),
  primary key(workspace,id)
);

create table bakery.marketing_consent_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace uuid not null references public.workspaces,
  email text not null,
  nonce uuid not null,
  token_hash text,
  kind text not null check (kind in ('verify','enroll')),
  status text not null default 'pending' check (status in ('pending','sending','done','retry','review','expired')),
  lease uuid,
  lease_until timestamptz,
  attempts int not null default 0,
  available_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),
  unique(workspace,nonce,kind),
  unique(workspace,token_hash)
);
create index marketing_consent_work on bakery.marketing_consent_jobs(workspace,available_at)
  where status in ('pending','retry','sending');

alter table bakery.marketing_contacts enable row level security;
alter table bakery.marketing_consent_events enable row level security;
alter table bakery.marketing_consent_jobs enable row level security;
revoke all on bakery.marketing_contacts,bakery.marketing_consent_events,bakery.marketing_consent_jobs from public,anon,authenticated;
grant select,insert,update on bakery.marketing_contacts,bakery.marketing_consent_jobs to service_role;
grant select,insert on bakery.marketing_consent_events to service_role;

create function public.bakery_request_marketing_consent(p_workspace uuid,p_email text,p_nonce uuid,p_hash text,p_origin text)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text,602));
  if (select count(*) from bakery.marketing_consent_jobs where workspace=p_workspace and kind='verify'
      and created_at>now()-interval '1 hour')>=30 then return false; end if;
  insert into bakery.marketing_contacts as c(workspace,email,status)
    values(p_workspace,p_email,'pending') on conflict(workspace,email) do update
      set requested_at=clock_timestamp()
      where c.status='pending' and c.requested_at<=now()-interval '1 hour';
  if not found then return false; end if;
  insert into bakery.marketing_consent_events(workspace,id,email,event,policy_version,origin)
    values(p_workspace,'request/' || p_nonce::text,p_email,'request','email-order-alerts-v1',p_origin);
  insert into bakery.marketing_consent_jobs(workspace,email,nonce,token_hash,kind)
    values(p_workspace,p_email,p_nonce,p_hash,'verify');
  return true;
end;
$$;

create function public.bakery_confirm_marketing_consent(p_workspace uuid,p_hash text,p_origin text)
returns boolean language plpgsql set search_path = '' as $$
declare job bakery.marketing_consent_jobs;
begin
  select * into job from bakery.marketing_consent_jobs
    where workspace=p_workspace and token_hash=p_hash and created_at>now()-interval '1 hour' and kind='verify';
  if not found then return false; end if;
  update bakery.marketing_contacts set status='confirmed',confirmed_at=clock_timestamp()
    where workspace=p_workspace and email=job.email and status='pending';
  if not found then
    return exists(select 1 from bakery.marketing_consent_events where workspace=p_workspace
      and id='confirm/' || job.nonce::text and event='confirm');
  end if;
  insert into bakery.marketing_consent_events(workspace,id,email,event,policy_version,origin)
    values(p_workspace,'confirm/' || job.nonce::text,job.email,'confirm','email-order-alerts-v1',p_origin);
  insert into bakery.marketing_consent_jobs(workspace,email,nonce,kind) values(p_workspace,job.email,job.nonce,'enroll');
  return true;
end;
$$;

create function public.bakery_record_marketing_opt_out(
  p_workspace uuid,p_email text,p_event text,p_at timestamptz
)
returns boolean language plpgsql set search_path = '' as $$
begin
  insert into bakery.marketing_consent_events(workspace,id,email,event,policy_version,origin,occurred_at)
    values(p_workspace,'resend/' || p_event,p_email,'provider_opt_out','email-order-alerts-v1','Resend',p_at)
    on conflict do nothing;
  if not found then return false; end if;
  insert into bakery.marketing_contacts as c(workspace,email,status) values(p_workspace,p_email,'unsubscribed')
    on conflict(workspace,email) do update set status='unsubscribed',provider_synced_at=null;
  return true;
end;
$$;

create function public.bakery_claim_marketing_consent(p_workspace uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare job bakery.marketing_consent_jobs;
begin
  update bakery.marketing_consent_jobs as q set status='expired',lease=null,lease_until=null
    where workspace=p_workspace and status in ('pending','retry','sending')
      and (kind='verify' and created_at<=now()-interval '1 hour'
        or exists(select 1 from bakery.marketing_contacts c where c.workspace=q.workspace and c.email=q.email and c.status='unsubscribed'));
  with next as (
    select q.id from bakery.marketing_consent_jobs q join bakery.marketing_contacts c
      on c.workspace=q.workspace and c.email=q.email
    where q.workspace=p_workspace and q.available_at<=clock_timestamp() and
      (q.status in ('pending','retry') or q.status='sending' and q.lease_until<=clock_timestamp())
      and (q.kind='verify' and c.status='pending' or q.kind='enroll' and c.status='confirmed')
    order by q.available_at,q.id limit 1 for update of q skip locked
  )
  update bakery.marketing_consent_jobs as q set status='sending',lease=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '60 seconds',attempts=attempts+1
  from next where q.id=next.id returning q.* into job;
  if not found then return null; end if;
  return jsonb_build_object('id',job.id,'lease',job.lease,'email',job.email,'nonce',job.nonce,
    'kind',job.kind,'tokenHash',job.token_hash);
end;
$$;

create function public.bakery_finish_marketing_consent(p_workspace uuid,p_id uuid,p_lease uuid,p_outcome text)
returns boolean language plpgsql set search_path = '' as $$
declare job bakery.marketing_consent_jobs;
begin
  if p_outcome not in ('done','retry','review') then raise exception 'Unknown consent job outcome' using errcode='23514'; end if;
  update bakery.marketing_consent_jobs set status=case when p_outcome='retry' and attempts>=8 then 'review' else p_outcome end,
    available_at=clock_timestamp()+make_interval(mins=>greatest(2,least(120,(2 ^ least(attempts,7))::int))),
    lease=null,lease_until=null
    where workspace=p_workspace and id=p_id and lease=p_lease and status='sending' returning * into job;
  if not found then return false; end if;
  if job.kind='enroll' and p_outcome='done' then
    update bakery.marketing_contacts set provider_synced_at=clock_timestamp()
      where workspace=p_workspace and email=job.email and status='confirmed';
  end if;
  return true;
end;
$$;

revoke all on function public.bakery_request_marketing_consent(uuid,text,uuid,text,text),
  public.bakery_confirm_marketing_consent(uuid,text,text),public.bakery_record_marketing_opt_out(uuid,text,text,timestamptz),
  public.bakery_claim_marketing_consent(uuid),public.bakery_finish_marketing_consent(uuid,uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.bakery_request_marketing_consent(uuid,text,uuid,text,text),
  public.bakery_confirm_marketing_consent(uuid,text,text),public.bakery_record_marketing_opt_out(uuid,text,text,timestamptz),
  public.bakery_claim_marketing_consent(uuid),public.bakery_finish_marketing_consent(uuid,uuid,uuid,text)
  to service_role;
