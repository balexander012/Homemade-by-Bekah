create table bakery.square_checkout_links (
  workspace uuid not null,
  order_id uuid not null,
  environment text not null check (environment in ('sandbox','production')),
  square_order_id text not null check (square_order_id ~ '^[a-zA-Z0-9_-]{1,100}$'),
  location_id text not null check (location_id ~ '^[a-zA-Z0-9_-]{1,100}$'),
  application_id text not null check (application_id ~ '^[a-zA-Z0-9_-]{1,100}$'),
  fulfillment_uid text not null check (fulfillment_uid ~ '^[a-zA-Z0-9_-]{1,100}$'),
  lines jsonb not null check (jsonb_typeof(lines)='object'),
  linked_at timestamptz not null default clock_timestamp(),
  primary key(workspace,order_id),
  unique(workspace,environment,square_order_id),
  foreign key (workspace,order_id) references bakery.orders(workspace,id)
);
alter table bakery.square_checkout_links enable row level security;
revoke all on bakery.square_checkout_links from public,anon,authenticated;
grant select,insert on bakery.square_checkout_links to service_role;

create function public.bakery_square_checkout_link(p_workspace uuid,p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(l)-'workspace' from bakery.square_checkout_links l where l.workspace=p_workspace and l.order_id=p_id;
$$;

create function public.bakery_square_checkout_status(p_workspace uuid,p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'state',case when o.cancelled_at is not null or o.status in ('failed','cancelled','expired')
      or o.status='held' and o.expires_at<=now() then 'released'
      when o.status in ('paid','refunded') then 'confirmed' else o.status end,
    'reason',case when o.cancelled_at is not null then 'fulfillment_canceled'
      when o.status in ('failed','cancelled') then 'card_declined'
      when o.status='held' and o.expires_at<=now() then 'hold_expired' end,
    'orderId',l.square_order_id,'paymentId',o.payment_id,'pickup',o.pickup_at,'amountCents',o.total
  )
  from bakery.orders o left join bakery.square_checkout_links l on l.workspace=o.workspace and l.order_id=o.id
  where o.workspace=p_workspace and o.id=p_id and o.input ? 'selections';
$$;

create function public.bakery_bind_square_checkout(p_workspace uuid,p_id uuid,p_data jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  current_link bakery.square_checkout_links;
  quote jsonb;
begin
  perform bakery.lock_booking_capacity(p_workspace);
  select * into o from bakery.orders where workspace=p_workspace and id=p_id and window_id is not null
    and input ? 'selections' for update;
  if not found then return jsonb_build_object('status','unlinked'); end if;
  select * into current_link from bakery.square_checkout_links where workspace=p_workspace and order_id=p_id;
  if found and (current_link.square_order_id is distinct from p_data->>'id'
    or current_link.environment is distinct from p_data->>'environment'
    or current_link.location_id is distinct from p_data->>'location'
    or current_link.application_id is distinct from p_data->>'application'
    or current_link.fulfillment_uid is distinct from p_data->>'fulfillment') then
    raise exception 'The Square order conflicts with this checkout' using errcode='23514';
  end if;
  select jsonb_object_agg(line->>'id',jsonb_build_array(
    line->>'squareVariationId',(line->>'quantity')::int,(line->>'unitPriceCents')::int,line->>'providerNote'
  )) into quote from jsonb_array_elements(o.items) line;
  if quote is null or quote is distinct from p_data->'lines'
    or (p_data->>'amount')::int is distinct from o.total
    or (p_data->>'pickup')::timestamptz is distinct from o.pickup_at
    or (p_data->>'reference')::uuid is distinct from o.id
    or (p_data->>'environment'='sandbox') is distinct from o.test then
    raise exception 'Square order does not match the reserved pickup and quote' using errcode='23514';
  end if;
  if current_link.order_id is null then
    if o.status<>'held' or (p_data->>'unpaid')::boolean is distinct from true then
      raise exception 'Square order must be verified before payment' using errcode='23514';
    end if;
    insert into bakery.square_checkout_links(workspace,order_id,environment,square_order_id,location_id,application_id,fulfillment_uid,lines)
      values(p_workspace,p_id,p_data->>'environment',p_data->>'id',p_data->>'location',
        p_data->>'application',p_data->>'fulfillment',quote);
  end if;
  -- A failed availability check rolls back the initial binding and paying transition together.
  return public.bakery_begin_payment(p_workspace,p_id) || jsonb_build_object('squareOrderId',p_data->>'id');
end;
$$;

create function public.bakery_sync_bound_checkout(
  p_workspace uuid,p_id uuid,p_payment jsonb,p_event text,p_fulfillment jsonb,p_details jsonb
)
returns text language plpgsql set search_path = '' as $$
declare
  binding bakery.square_checkout_links;
  observed text;
  projected text;
begin
  perform bakery.lock_booking_capacity(p_workspace);
  select * into binding from bakery.square_checkout_links where workspace=p_workspace and order_id=p_id;
  if not found then return 'unlinked'; end if;
  if binding.environment is distinct from p_payment->>'environment'
    or binding.square_order_id is distinct from p_payment->>'squareOrder'
    or binding.location_id is distinct from p_payment->>'location'
    or binding.application_id is distinct from p_payment->>'application'
    or (p_payment->>'reference')::uuid is distinct from p_id then return 'order_conflict'; end if;

  if p_payment->>'status'='paid' and (
    binding.fulfillment_uid is distinct from p_fulfillment->>'uid'
    or binding.lines is distinct from p_fulfillment->'checkoutLines'
    or coalesce(p_fulfillment->>'version','') !~ '^[1-9][0-9]{0,9}$'
  ) then return 'order_conflict'; end if;

  observed:=public.bakery_apply_payment(p_workspace,p_id,p_payment,p_event);
  if observed='unlinked' or p_payment->>'status'<>'paid' then return observed; end if;

  projected:=public.bakery_apply_square_fulfillment(p_workspace,binding.square_order_id,p_payment->>'id',
    binding.environment='sandbox',p_fulfillment);
  if projected in ('applied','stale') and p_details<>'{}'::jsonb then
    insert into bakery.square_order_details as d
      (workspace,order_id,environment,square_order_id,order_version,payment_updated_at,details)
    values(p_workspace,p_id,binding.environment,binding.square_order_id,(p_fulfillment->>'version')::int,
      (p_payment->>'updatedAt')::timestamptz,p_details)
    on conflict(workspace,order_id) do update set
      order_version=excluded.order_version,payment_updated_at=excluded.payment_updated_at,
      details=excluded.details,recorded_at=clock_timestamp()
    where d.order_version<=excluded.order_version and d.payment_updated_at<=excluded.payment_updated_at
      and (d.order_version,d.payment_updated_at,d.details) is distinct from
          (excluded.order_version,excluded.payment_updated_at,excluded.details);
  end if;
  update bakery.outbox as q set status='skipped',updated_at=clock_timestamp()
    where q.workspace=p_workspace and q.reference=p_id and q.kind='paid_order' and q.status in ('pending','failed')
      and exists(select 1 from bakery.orders o where o.workspace=p_workspace and o.id=p_id
        and (o.cancelled_at is not null or o.picked_up_at is not null or o.status='refunded'));
  return case when projected='stale' then observed else projected end;
end;
$$;

revoke all on function public.bakery_square_checkout_link(uuid,uuid),public.bakery_square_checkout_status(uuid,uuid),
  public.bakery_bind_square_checkout(uuid,uuid,jsonb),public.bakery_sync_bound_checkout(uuid,uuid,jsonb,text,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function public.bakery_square_checkout_link(uuid,uuid),public.bakery_square_checkout_status(uuid,uuid),
  public.bakery_bind_square_checkout(uuid,uuid,jsonb),public.bakery_sync_bound_checkout(uuid,uuid,jsonb,text,jsonb,jsonb)
  to service_role;

create or replace function bakery.order_reserves_capacity(o bakery.orders,p_at timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select (not o.test or o.window_id is not null and o.input ? 'selections' and o.input->>'test'='true') and (o.status='paying' or (o.cancelled_at is null and (
    o.status in ('paid','refunded')
    or (o.status='held' and (o.manual_confirmed_at is not null or o.expires_at>p_at))
  )));
$$;

create or replace function public.bakery_reserve(p_workspace uuid,p_id uuid,p_window uuid,p_data jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  w bakery.windows;
  existing bakery.orders;
  v bakery.variants;
  slot bakery.slots;
  selection record;
  pickup timestamptz := (p_data->>'pickup')::timestamptz;
  line_items jsonb := '[]';
  amount bigint := 0;
begin
  perform bakery.lock_booking_capacity(p_workspace);
  select * into w from bakery.windows where id=p_window and workspace=p_workspace for update;
  if not found then raise exception 'Ordering is closed' using errcode='23514'; end if;
  select * into existing from bakery.orders where id=p_id;
  if found then
    if existing.workspace<>p_workspace or existing.window_id is distinct from p_window or existing.input is distinct from p_data then
      raise exception 'Checkout reference already in use' using errcode='23505';
    end if;
    return jsonb_build_object('id',existing.id,'amount',existing.total,'status',
      case when existing.status='held' and existing.cancelled_at is not null then 'cancelled'
        when existing.status='held' and existing.expires_at<=clock_timestamp() then 'expired' else existing.status end);
  end if;
  if w.state<>'open' or clock_timestamp()<w.opens_at or clock_timestamp()>=w.closes_at
    then raise exception 'Ordering is closed' using errcode='23514'; end if;
  select * into slot from bakery.slots where window_id=w.id and pickup_at=pickup;
  if not found or pickup<=clock_timestamp()
    or slot.capacity<=bakery.pickup_units_used(p_workspace,pickup,clock_timestamp())
    then raise exception 'Pickup time is no longer available' using errcode='23514'; end if;
  for selection in select key id,value::integer quantity from jsonb_each_text(p_data->'items') loop
    select * into v from bakery.variants where window_id=w.id and id=selection.id;
    if not found or v.sold_out or selection.quantity not between 1 and 1000 then
      raise exception 'Item is unavailable' using errcode='23514'; end if;
    if v.capacity-bakery.variant_units_used(p_workspace,w.id,selection.id,clock_timestamp())<selection.quantity then raise exception 'Item is sold out' using errcode='23514'; end if;
    amount := amount + v.price::bigint * selection.quantity;
    line_items := line_items || jsonb_build_array(jsonb_build_object(
      'id',v.id,'label',v.label,'quantity',selection.quantity,'mapping',v.mapping));
  end loop;
  if amount not between 1 and 100000000 then raise exception 'Invalid checkout total' using errcode='23514'; end if;
  insert into bakery.orders(id,workspace,window_id,buyer,email,pickup_at,items,total,test,status,expires_at,input)
    values(p_id,p_workspace,w.id,p_data->>'buyer',p_data->>'email',pickup,line_items,amount,
      coalesce((p_data ? 'selections' and (p_data->>'test')::boolean),false),'held',
      clock_timestamp()+interval '10 minutes',p_data);
  return jsonb_build_object('id',p_id,'amount',amount,'status','held');
end;
$$;

create or replace function public.bakery_begin_payment(p_workspace uuid,p_id uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  w bakery.windows;
begin
  perform bakery.lock_booking_capacity(p_workspace);
  select * into o from bakery.orders where id=p_id and workspace=p_workspace;
  if not found or o.window_id is null or exists(
    select 1 from bakery.manual_orders m where m.workspace=p_workspace and m.order_id=p_id
  ) then raise exception 'Reservation not found' using errcode='23514'; end if;
  select * into w from bakery.windows where id=o.window_id for update;
  select * into o from bakery.orders where id=p_id for update;
  if o.input ? 'selections' and not exists(
    select 1 from bakery.square_checkout_links l where l.workspace=p_workspace and l.order_id=p_id
  ) then raise exception 'Verify the Square order before payment' using errcode='23514'; end if;
  if o.status='held' then
    if o.cancelled_at is not null or o.expires_at<=clock_timestamp() or w.state<>'open' or clock_timestamp()>=w.closes_at or clock_timestamp()>=o.pickup_at
      or not exists(select 1 from bakery.slots where window_id=w.id and pickup_at=o.pickup_at
        and capacity>bakery.pickup_units_used(p_workspace,o.pickup_at,clock_timestamp(),o.id))
      or exists(
        select 1 from (
          select coalesce(i->>'variantId',i->>'id') as id,sum((i->>'quantity')::int) as units
          from jsonb_array_elements(o.items) i group by coalesce(i->>'variantId',i->>'id')
        ) request left join bakery.variants v on v.window_id=w.id and v.id=request.id
        where v.id is null or v.sold_out
          or v.capacity-bakery.variant_units_used(p_workspace,w.id,request.id,clock_timestamp(),o.id)<request.units
      )
      then raise exception 'Reservation is no longer available' using errcode='23514'; end if;
    update bakery.orders set status='paying' where id=o.id returning * into o;
  end if;
  return jsonb_build_object('id',o.id,'amount',o.total,'status',o.status,'idempotencyKey',o.id);
end;
$$;

create or replace function public.bakery_reserve_structured(p_workspace uuid,p_id uuid,p_window uuid,p_data jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  selection record;
  choice record;
  catalog bakery.checkout_catalog;
  priced bakery.variants;
  slots jsonb := '[]'::jsonb;
  result jsonb;
  option_count int;
  label_suffix text;
  totals jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text || '/catalog',0));
  select jsonb_object_agg(id,units) into totals from (
    select s->>'variantId' as id,sum((s->>'quantity')::int) as units
    from jsonb_array_elements(p_data->'selections') s group by s->>'variantId'
  ) counts;
  if totals is distinct from p_data->'items' or jsonb_array_length(p_data->'selections') not between 1 and 50
    then raise exception 'The item quantities do not match the order selections' using errcode='23514'; end if;
  result:=public.bakery_reserve(p_workspace,p_id,p_window,p_data);
  select o.items into slots from bakery.orders o where o.workspace=p_workspace and o.id=p_id
    and exists(select 1 from jsonb_array_elements(o.items) l where l ? 'variantId');
  if found then return result || jsonb_build_object('quotedItems',slots); end if;
  if result->>'status'<>'held' then return result; end if;
  slots:='[]'::jsonb;
  for selection in select value as data,ordinality as ordinal from jsonb_array_elements(p_data->'selections') with ordinality loop
    select * into catalog from bakery.checkout_catalog where workspace=p_workspace and id=selection.data->>'variantId' and active;
    if not found or catalog.revision<>(selection.data->>'catalogRevision')::int
      or (selection.data->>'quantity')::int not between 1 and 1000
      then raise exception 'Refresh this product before checking out' using errcode='40001'; end if;
    select * into priced from bakery.variants where window_id=p_window and id=catalog.id;
    option_count:=0;
    label_suffix:='';
    for choice in select key,value from jsonb_each_text(selection.data->'flavors') order by key loop
      if not (catalog.flavors ? choice.key) or choice.value::int not between 1 and catalog.selection_size
        then raise exception 'Choose a valid flavor allocation' using errcode='23514'; end if;
      option_count:=option_count+choice.value::int;
      label_suffix:=label_suffix || case when label_suffix='' then ' · ' else ', ' end ||
        choice.value || ' × ' || (catalog.flavors->>choice.key);
    end loop;
    if option_count<>catalog.selection_size then
      raise exception 'Fill this product with its exact quantity of flavors' using errcode='23514';
    end if;
    slots:=slots || jsonb_build_array(jsonb_build_object(
      'id','s-' || md5(p_id::text || '/' || selection.ordinal::text),
      'variantId',catalog.id,'squareVariationId',catalog.square_variation_id,
      'label',catalog.label || label_suffix,'catalogRevision',catalog.revision,
      'providerNote',case when option_count>0 then case when catalog.selection_size=1
        then 'Flavor: ' || (select value from jsonb_each_text(catalog.flavors)
          where key=(select key from jsonb_each_text(selection.data->'flavors') limit 1))
        else substr(label_suffix,4) end end,
      'flavors',selection.data->'flavors','quantity',(selection.data->>'quantity')::int,
      'unitPriceCents',priced.price,'mapping',case when option_count=0 then priced.mapping else null end
    ));
  end loop;
  update bakery.orders set items=slots where workspace=p_workspace and id=p_id;
  return result || jsonb_build_object('quotedItems',slots);
end;
$$;

create or replace function public.bakery_apply_payment(p_workspace uuid,p_id uuid,p_payment jsonb,p_event text default null)
returns text language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  next_status text := p_payment->>'status';
  refunded int := (p_payment->>'refund')::int;
  stamp timestamptz := (p_payment->>'updatedAt')::timestamptz;
begin
  select * into o from bakery.orders where id=p_id and workspace=p_workspace for update;
  if not found or exists(select 1 from bakery.manual_orders where workspace=p_workspace and order_id=p_id)
    then return 'unlinked'; end if;
  if o.input ? 'selections' and not exists(
    select 1 from bakery.square_checkout_links l where l.workspace=p_workspace and l.order_id=o.id
      and l.square_order_id=p_payment->>'squareOrder' and l.environment=p_payment->>'environment'
      and l.location_id=p_payment->>'location' and l.application_id=p_payment->>'application'
  ) then return 'unlinked'; end if;
  if next_status not in ('paid','failed','pending','cancelled') or (p_payment->>'amount')::int<>o.total or refunded not between 0 and o.total
    or (o.payment_id is not null and o.payment_id<>p_payment->>'id') or o.status in ('held','expired')
    then raise exception 'Payment does not match a submitted checkout' using errcode='23514'; end if;
  if p_event is not null then
    insert into bakery.events(id) values (p_event) on conflict do nothing;
    if not found then return 'replayed'; end if;
  end if;
  if o.payment_updated_at>stamp then return 'stale'; end if;
  if o.status in ('paid','refunded') and next_status<>'paid' then return 'stale'; end if;
  if refunded<o.refund then return 'stale'; end if;
  update bakery.orders set payment_id=p_payment->>'id',payment_updated_at=stamp,
    status=case when next_status='paid' and refunded=o.total then 'refunded'
      when next_status='pending' then o.status else next_status end,
    refund=refunded, refund_reviewed=case when o.refund=refunded then o.refund_reviewed else 0 end, cancelled_lines=case when o.refund=refunded then o.cancelled_lines else '{}'::jsonb end
    where id=o.id;
  if next_status='paid' and refunded<o.total and not o.test and o.cancelled_at is null then
    insert into bakery.outbox(workspace,kind,reference) values (p_workspace,'paid_order',o.id)
      on conflict (workspace,kind,reference) do nothing;
  end if;
  return 'applied';
end;
$$;


create or replace function public.bakery_cancel_fulfillment(p_workspace uuid,p_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  update bakery.orders o set cancelled_at=coalesce(o.cancelled_at,clock_timestamp())
    where o.id=p_id and o.workspace=p_workspace and o.picked_up_at is null
      and not coalesce(o.input ? 'selections',false)
      and not exists(select 1 from bakery.manual_orders m where m.workspace=p_workspace and m.order_id=o.id);
  if not found then raise exception 'Order cannot be cancelled for pickup' using errcode='23514'; end if;
end;
$$;

create or replace function public.bakery_apply_square_fulfillment(
  p_workspace uuid,p_reference text,p_payment text,p_test boolean,p_data jsonb
)
returns text language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  binding bakery.square_checkout_links;
  stamp timestamptz := (p_data->>'updatedAt')::timestamptz;
  revision int := (p_data->>'version')::int;
  fulfillment text := p_data->>'state';
  pickup timestamptz := (p_data->>'pickup')::timestamptz;
  fulfillment_uid text := p_data->>'uid';
begin
  perform bakery.lock_booking_capacity(p_workspace);
  select * into binding from bakery.square_checkout_links where workspace=p_workspace and square_order_id=p_reference
    and environment=case when p_test then 'sandbox' else 'production' end;
  select * into o from bakery.orders
    where workspace=p_workspace and test=p_test and payment_id=p_payment and status in ('paid','refunded')
      and (id=binding.order_id or window_id is null and input->>'squareOrderId'=p_reference)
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
    or (pickup<>o.pickup_at and pickup>clock_timestamp() and fulfillment<>'COMPLETED' and exists(
      select 1 from bakery.windows w join bakery.slots s on s.window_id=w.id
      where w.workspace=p_workspace and w.state='open' and s.pickup_at=pickup
        and s.capacity<=bakery.pickup_units_used(p_workspace,pickup,clock_timestamp(),o.id)
    ))
    or (binding.order_id is not null and (
      binding.fulfillment_uid is distinct from fulfillment_uid or binding.lines is distinct from p_data->'checkoutLines'
      or (pickup<>o.pickup_at and not exists(select 1 from bakery.slots s where s.window_id=o.window_id and s.pickup_at=pickup
        and s.capacity>bakery.pickup_units_used(p_workspace,pickup,clock_timestamp(),o.id)))
    ))
    or (binding.order_id is null and p_data->'lines' is distinct from (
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

create or replace function public.bakery_square_pickup_recheck(p_workspace uuid,p_test boolean)
returns jsonb language sql set search_path = '' as $$
  select coalesce(jsonb_agg(q.reference order by q.checked nulls first,q.pickup_at),'[]'::jsonb) from (
    select coalesce(l.square_order_id,o.input->>'squareOrderId') as reference,o.square_fulfillment_checked_at as checked,o.pickup_at
    from bakery.orders o left join bakery.square_checkout_links l on l.workspace=o.workspace and l.order_id=o.id
    where o.workspace=p_workspace and o.test=p_test and (l.order_id is not null or o.input ? 'squareOrderId')
      and o.status in ('paid','refunded') and o.picked_up_at is null and o.cancelled_at is null
      and o.pickup_at>now()-interval '14 days'
      and (o.square_fulfillment_checked_at is null or o.square_fulfillment_checked_at<now()-interval '5 minutes')
    order by o.square_fulfillment_checked_at nulls first,o.pickup_at limit 12
  ) q;
$$;

create or replace function public.bakery_sandbox_pickups(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(pickup) order by pickup.pickup_at),'[]'::jsonb)
  from (
    select o.id, o.pickup_at, o.items, o.status, o.cancelled_at, o.picked_up_at from bakery.orders o
    where o.workspace=p_workspace and o.test and o.status in ('paid','refunded') and (
      o.input ? 'squareOrderId' or exists(select 1 from bakery.square_checkout_links l
        where l.workspace=o.workspace and l.order_id=o.id and l.environment='sandbox')
    )
    order by pickup_at desc limit 25
  ) pickup;
$$;

create or replace function public.bakery_order_history(p_workspace uuid,p_filter jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with eligible as (
    select o.id,o.buyer,o.pickup_at,o.picked_up_at,o.cancelled_at,o.total,o.refund,o.status,o.items,
      coalesce(case when o.square_fulfillment_state='PREPARED' then 'ready' end,o.kitchen_state) as kitchen_state,
      o.kitchen_revision,o.square_fulfillment_state,o.refund_reviewed,o.cancelled_lines,
      coalesce(d.square_order_id,o.input->>'squareOrderId') as square_order_id,
      coalesce(m.placed_at,(d.details->>'placedAt')::timestamptz) as placed_at,
      m.channel as manual_channel,o.manual_confirmed_at
    from bakery.orders o left join bakery.square_order_details d on d.workspace=o.workspace and d.order_id=o.id
    left join bakery.manual_orders m on m.workspace=o.workspace and m.order_id=o.id
    where o.workspace=p_workspace and not o.test and (o.status in ('paid','paying','refunded','cancelled')
      or m.order_id is not null and o.status='held')
  ), displayed as (
    select e.* from eligible e
    where (
      coalesce(p_filter->>'view','upcoming')='all'
      or (p_filter->>'view'='completed' and picked_up_at is not null)
      or (p_filter->>'view'='canceled' and (cancelled_at is not null or status='cancelled'))
      or (p_filter->>'view'='refunded' and refund>0)
      or (p_filter->>'view'='review' and (status in ('held','paying') or refund>refund_reviewed))
      or (picked_up_at is null and cancelled_at is null and (status in ('paid','refunded') or manual_channel is not null and status='held') and (
        p_filter->>'view'=kitchen_state
        or (p_filter->>'view'='today' and (pickup_at at time zone 'America/New_York')::date=(now() at time zone 'America/New_York')::date)
        or (p_filter->>'view'='upcoming' and (pickup_at at time zone 'America/New_York')::date>=(now() at time zone 'America/New_York')::date)
      )))
      and (
        nullif(p_filter->>'date','') is null
        or case when p_filter->>'dateField'='placed' then (placed_at at time zone 'America/New_York')::date
                else (pickup_at at time zone 'America/New_York')::date end = (p_filter->>'date')::date
      )
      and (nullif(p_filter->>'query','') is null
        or strpos(lower(buyer),lower(p_filter->>'query'))>0
        or strpos(lower(id::text),lower(p_filter->>'query'))>0
        or strpos(lower(square_order_id),lower(p_filter->>'query'))>0
        or exists(select 1 from jsonb_array_elements(items) i where strpos(lower(i->>'label'),lower(p_filter->>'query'))>0))
    order by pickup_at desc,id desc
    offset (coalesce((p_filter->>'page')::int,0)*25)
    limit 26
  )
  select coalesce(jsonb_agg(to_jsonb(displayed) order by pickup_at desc,id desc),'[]'::jsonb)
  from displayed;
$$;

create or replace function public.bakery_order_details(p_workspace uuid,p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(o)-'input' || jsonb_build_object(
    'square_order_id',coalesce(d.square_order_id,o.input->>'squareOrderId'),'provider',d.details,
    'manual',to_jsonb(m)-'primary_input'-'actor'-'workspace'-'order_id',
    'audit',coalesce((select jsonb_agg(q.entry order by q.at desc,q.id desc) from (
      select jsonb_build_object('action',a.action,'at',a.at) as entry,a.at,a.id
      from bakery.audit a where a.workspace=p_workspace and
        (a.reference=o.id::text or starts_with(a.reference,o.id::text || '/'))
      order by a.at desc,a.id desc limit 25
    ) q),'[]'::jsonb))
  from bakery.orders o left join bakery.square_order_details d on d.workspace=o.workspace and d.order_id=o.id
  left join bakery.manual_orders m on m.workspace=o.workspace and m.order_id=o.id
  where o.workspace=p_workspace and o.id=p_id and not o.test
    and (o.status in ('paid','paying','refunded','cancelled') or m.order_id is not null and o.status='held');
$$;
