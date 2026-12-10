create table bakery.customer_mail (
  id uuid primary key default gen_random_uuid(),
  workspace uuid not null references public.workspaces,
  order_id uuid not null references bakery.orders,
  kind text not null check (kind in ('confirmation','pickup_changed','pickup_reminder','ready','canceled','refund')),
  revision_key text not null,
  template_version int not null default 1,
  recipient text not null,
  payload jsonb not null,
  send_after timestamptz not null,
  status text not null default 'pending' check (status in ('pending','sending','accepted','delivered','retry','suppressed','canceled','review')),
  attempts int not null default 0,
  first_attempt_at timestamptz,
  lease uuid,
  lease_until timestamptz,
  provider_id uuid,
  provider_event_at timestamptz,
  last_error text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique(workspace,order_id,kind,revision_key),
  unique(workspace,provider_id)
);
create index customer_mail_due on bakery.customer_mail(workspace,send_after) where status in ('pending','retry','sending');

create table bakery.resend_receipts (
  workspace uuid not null references public.workspaces,
  id text not null,
  provider_id uuid not null,
  state text not null check (state in ('delivered','suppressed','review')),
  happened_at timestamptz not null,
  primary key(workspace,id)
);
create index resend_email_receipts on bakery.resend_receipts(workspace,provider_id,happened_at);

create table bakery.customer_mail_suppressions (
  workspace uuid not null references public.workspaces,
  email text not null,
  suppressed_at timestamptz not null,
  reason text not null,
  primary key(workspace,email)
);

alter table bakery.customer_mail enable row level security;
alter table bakery.resend_receipts enable row level security;
alter table bakery.customer_mail_suppressions enable row level security;
revoke all on bakery.customer_mail,bakery.resend_receipts,bakery.customer_mail_suppressions from public,anon,authenticated;
grant select,insert,update on bakery.customer_mail to service_role;
grant select,insert on bakery.resend_receipts,bakery.customer_mail_suppressions to service_role;

create function bakery.enqueue_customer_mail(
  o bakery.orders,p_kind text,p_revision text,p_send_after timestamptz
)
returns void language sql set search_path = '' as $$
  insert into bakery.customer_mail(workspace,order_id,kind,revision_key,recipient,payload,send_after)
    select o.workspace,o.id,p_kind,p_revision,lower(trim(o.email)),jsonb_build_object(
      'buyer',o.buyer,'pickup',o.pickup_at,'total',o.total,'refund',o.refund,
      'items',(select jsonb_agg(jsonb_build_object('name',item->>'label','quantity',item->'quantity'))
        from jsonb_array_elements(o.items) item)),p_send_after
    where not o.test and o.email is not null and o.email<>''
  on conflict(workspace,order_id,kind,revision_key) do nothing;
$$;

create function bakery.track_customer_order_mail()
returns trigger language plpgsql set search_path = '' as $$
declare stamp timestamptz := clock_timestamp();
begin
  if new.test or new.email is null then return new; end if;
  if new.status='paid' and new.cancelled_at is null and new.picked_up_at is null and
    (tg_op='INSERT' or old.status is distinct from new.status and old.status<>'refunded') then
    perform bakery.enqueue_customer_mail(new,'confirmation','paid',stamp);
    if new.pickup_at>stamp+interval '2 hours' then
      perform bakery.enqueue_customer_mail(new,'pickup_reminder',new.pickup_at::text,greatest(stamp,new.pickup_at-interval '1 day'));
    end if;
  end if;
  if tg_op='UPDATE' then
    if new.pickup_at<>old.pickup_at and new.status='paid' and new.cancelled_at is null and new.picked_up_at is null then
      perform bakery.enqueue_customer_mail(new,'pickup_changed',new.pickup_at::text || '/' || coalesce(new.square_order_version,0)::text,stamp);
      if new.pickup_at>stamp+interval '2 hours' then
        perform bakery.enqueue_customer_mail(new,'pickup_reminder',new.pickup_at::text,greatest(stamp,new.pickup_at-interval '1 day'));
      end if;
    end if;
    if (new.kitchen_state='ready' and old.kitchen_state<>'ready'
      or new.square_fulfillment_state='PREPARED' and old.square_fulfillment_state is distinct from 'PREPARED')
      and new.status='paid' and new.cancelled_at is null and new.picked_up_at is null then
      perform bakery.enqueue_customer_mail(new,'ready','ready',stamp);
    end if;
    if new.cancelled_at is not null and old.cancelled_at is null then
      perform bakery.enqueue_customer_mail(new,'canceled','canceled',stamp);
    end if;
    if new.refund>old.refund then
      perform bakery.enqueue_customer_mail(new,'refund',new.refund::text,stamp);
    end if;
  end if;
  return new;
end;
$$;
create trigger track_customer_order_mail
  after insert or update of status,pickup_at,refund,cancelled_at,kitchen_state,square_fulfillment_state on bakery.orders
  for each row execute function bakery.track_customer_order_mail();

create function public.bakery_claim_customer_mail(p_workspace uuid,p_since timestamptz,p_refunds boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare job bakery.customer_mail; o bakery.orders; usable boolean;
begin
  update bakery.customer_mail set status='review',last_error='idempotency_window_elapsed',lease=null,lease_until=null,updated_at=clock_timestamp()
    where workspace=p_workspace and status in ('retry','sending') and first_attempt_at<=clock_timestamp()-interval '23 hours'
      and (lease_until is null or lease_until<=clock_timestamp());
  select * into job from bakery.customer_mail
    where workspace=p_workspace and created_at>=p_since and send_after<=clock_timestamp()
      and (kind<>'refund' or p_refunds)
      and (status in ('pending','retry') or status='sending' and lease_until<=clock_timestamp())
    order by send_after,id limit 1 for update skip locked;
  if not found then return null; end if;
  select * into o from bakery.orders where workspace=p_workspace and id=job.order_id;
  usable := found and not o.test and lower(trim(o.email))=job.recipient and case
    when job.kind='canceled' then o.cancelled_at is not null
    when job.kind='refund' then o.refund=(job.payload->>'refund')::int
    else o.status='paid' and o.cancelled_at is null and o.picked_up_at is null
      and o.pickup_at=(job.payload->>'pickup')::timestamptz and o.pickup_at>clock_timestamp()
      and job.send_after>clock_timestamp()-interval '12 hours' end;
  if not coalesce(usable,false) then
    update bakery.customer_mail set status='canceled',updated_at=clock_timestamp() where id=job.id;
    return jsonb_build_object('skipped',true);
  end if;
  if exists(select 1 from bakery.customer_mail_suppressions where workspace=p_workspace and email=job.recipient) then
    update bakery.customer_mail set status='suppressed',updated_at=clock_timestamp() where id=job.id;
    return jsonb_build_object('skipped',true);
  end if;
  update bakery.customer_mail set status='sending',lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds',
    attempts=attempts+1,first_attempt_at=coalesce(first_attempt_at,clock_timestamp()),updated_at=clock_timestamp()
    where id=job.id returning * into job;
  return jsonb_build_object('id',job.id,'order',job.order_id,'lease',job.lease,'kind',job.kind,
    'recipient',job.recipient,'payload',job.payload,'templateVersion',job.template_version);
end;
$$;

create function public.bakery_finish_customer_mail(
  p_workspace uuid,p_id uuid,p_lease uuid,p_state text,p_provider uuid,p_error text
)
returns boolean language plpgsql set search_path = '' as $$
declare job bakery.customer_mail; receipt bakery.resend_receipts;
begin
  select * into job from bakery.customer_mail
    where workspace=p_workspace and id=p_id and lease=p_lease and status='sending' for update;
  if not found then return false; end if;
  if p_state not in ('accepted','retry','review') or (p_state='accepted' and p_provider is null)
    then raise exception 'Unknown notification outcome' using errcode='23514'; end if;
  if p_provider is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_workspace::text || '/' || p_provider::text,0));
    select * into receipt from bakery.resend_receipts where workspace=p_workspace and provider_id=p_provider
      order by (state='suppressed') desc,happened_at desc limit 1;
  end if;
  update bakery.customer_mail set status=coalesce(receipt.state,case when p_state='retry' and attempts>=8 then 'review' else p_state end),
    provider_id=p_provider,provider_event_at=receipt.happened_at,last_error=p_error,lease=null,lease_until=null,
    send_after=case when p_state='retry' then clock_timestamp()+make_interval(mins=>least(120,(2^least(attempts,7))::int)) else send_after end,
    updated_at=clock_timestamp() where id=p_id;
  if receipt.state='suppressed' then
    insert into bakery.customer_mail_suppressions(workspace,email,suppressed_at,reason)
      values(p_workspace,job.recipient,receipt.happened_at,receipt.state) on conflict do nothing;
  end if;
  return true;
end;
$$;

create function public.bakery_record_resend_receipt(
  p_workspace uuid,p_event text,p_provider uuid,p_state text,p_at timestamptz
)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text || '/' || p_provider::text,0));
  insert into bakery.resend_receipts(workspace,id,provider_id,state,happened_at)
    values(p_workspace,p_event,p_provider,p_state,p_at) on conflict do nothing;
  if not found then return false; end if;
  if p_state='suppressed' then
    insert into bakery.customer_mail_suppressions(workspace,email,suppressed_at,reason)
      select p_workspace,recipient,p_at,p_state from bakery.customer_mail
      where workspace=p_workspace and provider_id=p_provider on conflict do nothing;
  end if;
  update bakery.customer_mail set status=p_state,provider_event_at=p_at,updated_at=clock_timestamp()
    where workspace=p_workspace and provider_id=p_provider and
      (p_state='suppressed' or status<>'suppressed' and provider_event_at<=p_at or provider_event_at is null);
  return true;
end;
$$;

revoke all on function bakery.enqueue_customer_mail(bakery.orders,text,text,timestamptz),bakery.track_customer_order_mail(),
  public.bakery_claim_customer_mail(uuid,timestamptz,boolean),
  public.bakery_finish_customer_mail(uuid,uuid,uuid,text,uuid,text),
  public.bakery_record_resend_receipt(uuid,text,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function bakery.enqueue_customer_mail(bakery.orders,text,text,timestamptz),bakery.track_customer_order_mail(),
  public.bakery_claim_customer_mail(uuid,timestamptz,boolean),
  public.bakery_finish_customer_mail(uuid,uuid,uuid,text,uuid,text),
  public.bakery_record_resend_receipt(uuid,text,uuid,text,timestamptz) to service_role;

alter table bakery.customer_mail add column delivery_payload jsonb;

create function public.bakery_prepare_customer_mail(p_workspace uuid,p_id uuid,p_lease uuid,p_payload jsonb)
returns jsonb language sql set search_path = '' as $$
  update bakery.customer_mail set delivery_payload=coalesce(delivery_payload,p_payload)
  where workspace=p_workspace and id=p_id and lease=p_lease and status='sending'
    and lease_until>clock_timestamp()
  returning delivery_payload;
$$;
revoke all on function public.bakery_prepare_customer_mail(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.bakery_prepare_customer_mail(uuid,uuid,uuid,jsonb) to service_role;
