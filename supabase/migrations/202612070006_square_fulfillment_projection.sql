-- Verified provider changes have no human actor. Keep existing human actor IDs.
alter table bakery.audit alter column actor drop not null;

alter table bakery.orders
  add column square_order_version integer check (square_order_version > 0),
  add column square_fulfillment_uid text,
  add column square_fulfillment_state text check (
    square_fulfillment_state in ('PROPOSED','RESERVED','PREPARED','COMPLETED','CANCELED','FAILED')
  ),
  add column square_order_updated_at timestamptz,
  add column square_fulfillment_checked_at timestamptz;

create index square_pickup_reconcile on bakery.orders (workspace,test,square_fulfillment_checked_at,pickup_at)
  where input ? 'squareOrderId';

create function public.bakery_apply_square_fulfillment(
  p_workspace uuid,p_reference text,p_payment text,p_test boolean,p_data jsonb
)
returns text language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  stamp timestamptz := (p_data->>'updatedAt')::timestamptz;
  revision int := (p_data->>'version')::int;
  fulfillment text := p_data->>'state';
  pickup timestamptz := (p_data->>'pickup')::timestamptz;
  fulfillment_uid text := p_data->>'uid';
begin
  select * into o from bakery.orders
    where workspace=p_workspace and test=p_test and window_id is null and input->>'squareOrderId'=p_reference
      and payment_id=p_payment and status in ('paid','refunded')
    for update;
  if not found then return 'unlinked'; end if;
  if stamp is null or revision is null or revision <= 0 or fulfillment is null
    or fulfillment not in ('PROPOSED','RESERVED','PREPARED','COMPLETED','CANCELED','FAILED')
    or pickup is null or fulfillment_uid is null or fulfillment_uid !~ '^[a-zA-Z0-9_-]{1,100}$'
    then raise exception 'A verified Square fulfillment snapshot is required' using errcode='23514'; end if;
  if o.square_order_version>=revision or o.square_order_updated_at>stamp then
    update bakery.orders set square_fulfillment_checked_at=clock_timestamp() where id=o.id;
    return 'stale';
  end if;
  if fulfillment='FAILED'
    or (o.square_fulfillment_uid is not null and o.square_fulfillment_uid<>fulfillment_uid)
    or (o.cancelled_at is not null and fulfillment<>'CANCELED')
    or (o.picked_up_at is not null and (fulfillment='CANCELED' or pickup<>o.pickup_at))
    or (fulfillment='CANCELED' and pickup<>o.pickup_at)
    or (p_data->'lines' is distinct from (
      select jsonb_object_agg(line->>'id',jsonb_build_array(line->>'label',(line->>'quantity')::int))
      from jsonb_array_elements(o.items) line
    ))
    then
      update bakery.orders set square_fulfillment_checked_at=clock_timestamp() where id=o.id;
      return 'order_conflict';
  end if;
  update bakery.orders set
    square_order_version=revision,square_fulfillment_uid=fulfillment_uid,
    square_fulfillment_state=fulfillment,square_order_updated_at=stamp,square_fulfillment_checked_at=clock_timestamp(),
    pickup_at=pickup,
    picked_up_at=case when fulfillment='COMPLETED' then coalesce(picked_up_at,stamp) else picked_up_at end,
    cancelled_at=case when fulfillment='CANCELED' then coalesce(cancelled_at,stamp) else cancelled_at end
    where id=o.id;
  if pickup<>o.pickup_at or fulfillment in ('COMPLETED','CANCELED') and fulfillment is distinct from o.square_fulfillment_state then
    insert into bakery.audit(workspace,action,reference)
    values(p_workspace,'square_fulfillment_' || lower(fulfillment),o.id::text || '/' || revision::text);
  end if;
  return 'applied';
end;
$$;

create function public.bakery_square_pickup_recheck(p_workspace uuid,p_test boolean)
returns jsonb language sql set search_path = '' as $$
  select coalesce(jsonb_agg(q.reference order by q.checked nulls first,q.pickup_at),'[]'::jsonb) from (
    select o.input->>'squareOrderId' as reference,o.square_fulfillment_checked_at as checked,o.pickup_at
    from bakery.orders o
    where o.workspace=p_workspace and o.test=p_test and o.input ? 'squareOrderId'
      and o.status in ('paid','refunded') and o.picked_up_at is null and o.cancelled_at is null
      and o.pickup_at>now()-interval '14 days'
      and (o.square_fulfillment_checked_at is null or o.square_fulfillment_checked_at<now()-interval '5 minutes')
    order by o.square_fulfillment_checked_at nulls first,o.pickup_at limit 12
  ) q;
$$;

revoke all on function public.bakery_apply_square_fulfillment(uuid,text,text,boolean,jsonb),
  public.bakery_square_pickup_recheck(uuid,boolean) from public,anon,authenticated;
grant execute on function public.bakery_apply_square_fulfillment(uuid,text,text,boolean,jsonb),
  public.bakery_square_pickup_recheck(uuid,boolean) to service_role;

create table bakery.square_order_details (
  workspace uuid not null references public.workspaces,
  order_id uuid not null references bakery.orders(id),
  environment text not null check (environment in ('sandbox','production')),
  square_order_id text not null,
  order_version integer not null,
  payment_updated_at timestamptz not null,
  recorded_at timestamptz not null default clock_timestamp(),
  details jsonb not null check (jsonb_typeof(details)='object'),
  primary key (workspace,order_id),
  unique (workspace,environment,square_order_id)
);
alter table bakery.square_order_details enable row level security;
revoke all on bakery.square_order_details from public,anon,authenticated;
grant select,insert,update on bakery.square_order_details to service_role;

create function public.bakery_sync_square_pickup(
  p_workspace uuid,p_id uuid,p_data jsonb,p_payment jsonb,p_event text,p_fulfillment jsonb,p_details jsonb default '{}'
)
returns text language plpgsql set search_path = '' as $$
declare
  payment_result text;
  fulfillment_result text;
  verified_lines jsonb;
  incoming_lines jsonb;
begin
  payment_result := public.bakery_import_square_pickup(p_workspace,p_id,p_data,p_payment,p_event);
  if payment_result='unlinked' then return payment_result; end if;
  select jsonb_object_agg(line->>'id',jsonb_build_array(line->>'variationId',line->'selection'->>'signature'))
    into verified_lines
  from bakery.square_order_details d cross join lateral jsonb_array_elements(d.details->'lines') line
  where d.workspace=p_workspace and d.order_id=p_id;
  select jsonb_object_agg(line->>'id',jsonb_build_array(line->>'variationId',line->'selection'->>'signature'))
    into incoming_lines from jsonb_array_elements(p_details->'lines') line;
  if verified_lines is not null and verified_lines is distinct from incoming_lines then
    return 'order_conflict';
  end if;
  fulfillment_result := public.bakery_apply_square_fulfillment(p_workspace,p_data->>'squareOrderId',
    p_payment->>'id',(p_data->>'test')::boolean,p_fulfillment);

  if p_details<>'{}'::jsonb and fulfillment_result in ('applied','stale') then
    insert into bakery.square_order_details as d
      (workspace,order_id,environment,square_order_id,order_version,payment_updated_at,details)
    values(p_workspace,p_id,case when (p_data->>'test')::boolean then 'sandbox' else 'production' end,
      p_data->>'squareOrderId',(p_fulfillment->>'version')::int,(p_payment->>'updatedAt')::timestamptz,p_details)
    on conflict (workspace,order_id) do update set
      order_version=excluded.order_version,payment_updated_at=excluded.payment_updated_at,
      details=excluded.details,recorded_at=clock_timestamp()
    where d.order_version<=excluded.order_version and d.payment_updated_at<=excluded.payment_updated_at
      and (d.order_version,d.payment_updated_at,d.details) is distinct from
          (excluded.order_version,excluded.payment_updated_at,excluded.details);
  end if;

  -- Suppress an unsent "new paid pickup" notification for terminal fulfillments.
  update bakery.outbox as q set status='skipped',updated_at=clock_timestamp()
    where q.workspace=p_workspace and q.reference=p_id and q.kind='paid_order' and q.status in ('pending','failed')
      and exists(select 1 from bakery.orders o where o.workspace=p_workspace and o.id=p_id
        and (o.cancelled_at is not null or o.picked_up_at is not null or o.status='refunded'));
  if fulfillment_result in ('unlinked','order_conflict','applied') then return fulfillment_result; end if;
  return payment_result;
end;
$$;

revoke all on function public.bakery_sync_square_pickup(uuid,uuid,jsonb,jsonb,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.bakery_sync_square_pickup(uuid,uuid,jsonb,jsonb,text,jsonb,jsonb) to service_role;
