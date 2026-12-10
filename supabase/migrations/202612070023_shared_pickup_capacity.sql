do $$
declare prior name;
begin
  select conname into strict prior from pg_constraint
    where conrelid='bakery.orders'::regclass and contype='c'
      and pg_get_constraintdef(oid) like '%manual_confirmed_at IS NULL%'
      and pg_get_constraintdef(oid) like '%window_id IS NULL%';
  execute format('alter table bakery.orders drop constraint %I',prior);
end;
$$;
alter table bakery.orders add constraint bakery_manual_confirmation_is_live
  check (manual_confirmed_at is null or not test);

-- Checkout and staff reservations use one lock order: workspace, window, then order.
create function bakery.lock_booking_capacity(p_workspace uuid)
returns void language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(p_workspace::text,314159));
$$;

create function bakery.order_reserves_capacity(o bakery.orders,p_at timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select not o.test and (o.status='paying' or (o.cancelled_at is null and (
    o.status in ('paid','refunded')
    or (o.status='held' and (o.manual_confirmed_at is not null or o.expires_at>p_at))
  )));
$$;

create function bakery.pickup_units_used(p_workspace uuid,p_pickup timestamptz,p_at timestamptz,p_except uuid default null)
returns bigint language sql stable set search_path = '' as $$
  select count(*) from bakery.orders o
  where o.workspace=p_workspace and o.pickup_at=p_pickup and o.id is distinct from p_except
    and bakery.order_reserves_capacity(o,p_at)
    and (o.status='paying' or o.status='held' or exists(
      select 1 from jsonb_array_elements(o.items) i
      where (i->>'quantity')::int>coalesce((o.cancelled_lines->>(i->>'id'))::int,0)
    ));
$$;

create function bakery.variant_units_used(p_workspace uuid,p_window uuid,p_variant text,p_at timestamptz,p_except uuid default null)
returns bigint language sql stable set search_path = '' as $$
  select coalesce(sum((line->>'quantity')::int-coalesce((o.cancelled_lines->>(line->>'id'))::int,0)),0)
  from bakery.orders o cross join lateral jsonb_array_elements(o.items) line
  where o.workspace=p_workspace and o.window_id=p_window and o.id is distinct from p_except
    and coalesce(line->>'variantId',line->>'id')=p_variant and bakery.order_reserves_capacity(o,p_at);
$$;

create function bakery.validate_manual_pickup(
  p_workspace uuid,p_id uuid,p_window uuid,p_pickup timestamptz,p_lines jsonb,p_check_capacity boolean
)
returns void language plpgsql set search_path = '' as $$
declare
  selected bakery.windows;
  pickup_limit integer;
  item record;
  current_variant bakery.variants;
  stamp timestamptz := clock_timestamp();
begin
  if p_window is null then
    if exists(select 1 from bakery.slots s join bakery.windows w on w.id=s.window_id
      where w.workspace=p_workspace and w.state in ('draft','open') and s.pickup_at=p_pickup) then
      raise exception 'Choose the ordering window and products for this pickup time' using errcode='23514';
    end if;
    return;
  end if;
  select * into selected from bakery.windows where id=p_window and workspace=p_workspace for update;
  if not found or selected.state='closed' then
    raise exception 'Choose an available ordering window' using errcode='23514';
  end if;
  select capacity into pickup_limit from bakery.slots where window_id=p_window and pickup_at=p_pickup;
  if not found or (p_check_capacity and pickup_limit<=bakery.pickup_units_used(p_workspace,p_pickup,stamp,p_id)) then
    raise exception 'Choose an available pickup time in this window' using errcode='23514';
  end if;
  for item in select line->>'variantId' as id,sum((line->>'quantity')::int) as quantity
    from jsonb_array_elements(p_lines) line group by line->>'variantId'
  loop
    select * into current_variant from bakery.variants where window_id=p_window and id=item.id;
    if not found then
      raise exception 'Choose the matching storefront product for every item' using errcode='23514';
    end if;
    if p_check_capacity and (current_variant.sold_out or
      current_variant.capacity-bakery.variant_units_used(p_workspace,p_window,item.id,stamp,p_id)<item.quantity) then
      raise exception 'A product lacks enough remaining capacity' using errcode='23514';
    end if;
  end loop;
end;
$$;

create or replace function bakery.window_availability(w bakery.windows)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id',w.id,'label',w.label,'opensAt',w.opens_at,'closesAt',w.closes_at,
    'revision',w.revision,'open',w.state='open' and now()>=w.opens_at and now()<w.closes_at,
    'variants',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',v.id,'label',v.label,'price',v.price,
        'available',w.state='open' and now()>=w.opens_at and now()<w.closes_at
          and not v.sold_out and v.capacity>bakery.variant_units_used(w.workspace,w.id,v.id,now())
      ) order by v.label,v.id) from bakery.variants v where v.window_id=w.id
    ),'[]'::jsonb),
    'slots',coalesce((
      select jsonb_agg(s.pickup_at order by s.pickup_at)
      from bakery.slots s where s.window_id=w.id and s.pickup_at>now()
        and s.capacity>bakery.pickup_units_used(w.workspace,s.pickup_at,now())
    ),'[]'::jsonb)
  );
$$;

create function public.bakery_manual_pickup_choices(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(q) order by q.opens_at,q.id),'[]'::jsonb) from (
    select w.id,w.label,w.opens_at,
      coalesce((select jsonb_agg(jsonb_build_object(
        'pickup',s.pickup_at,'open',s.capacity>bakery.pickup_units_used(w.workspace,s.pickup_at,now())
      ) order by s.pickup_at) from bakery.slots s where s.window_id=w.id and s.pickup_at>now()),'[]'::jsonb) as slots,
      coalesce((select jsonb_agg(jsonb_build_object(
        'id',v.id,'label',v.label,'remaining',case when v.sold_out then 0
          else greatest(0,v.capacity-bakery.variant_units_used(w.workspace,w.id,v.id,now())) end
      ) order by v.label,v.id) from bakery.variants v where v.window_id=w.id),'[]'::jsonb) as variants
    from bakery.windows w where w.workspace=p_workspace and w.state in ('draft','open')
      and exists(select 1 from bakery.slots s where s.window_id=w.id and s.pickup_at>now())
  ) q;
$$;

revoke all on function bakery.lock_booking_capacity(uuid),bakery.order_reserves_capacity(bakery.orders,timestamptz),
  bakery.pickup_units_used(uuid,timestamptz,timestamptz,uuid),bakery.variant_units_used(uuid,uuid,text,timestamptz,uuid),
  bakery.validate_manual_pickup(uuid,uuid,uuid,timestamptz,jsonb,boolean),
  public.bakery_manual_pickup_choices(uuid) from public,anon,authenticated;
grant execute on function bakery.lock_booking_capacity(uuid),bakery.order_reserves_capacity(bakery.orders,timestamptz),
  bakery.pickup_units_used(uuid,timestamptz,timestamptz,uuid),bakery.variant_units_used(uuid,uuid,text,timestamptz,uuid),
  bakery.validate_manual_pickup(uuid,uuid,uuid,timestamptz,jsonb,boolean),
  public.bakery_manual_pickup_choices(uuid) to service_role;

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
    values(p_id,p_workspace,w.id,p_data->>'buyer',p_data->>'email',pickup,line_items,amount,false,'held',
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

create or replace function public.bakery_create_manual_order(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  saved bakery.manual_orders;
  chosen_window uuid := (p_data->>'windowId')::uuid;
  confirmed boolean := coalesce((p_data->>'confirmed')::boolean,false);
  pickup timestamptz := (p_data->>'pickup')::timestamptz;
  placed timestamptz := (p_data->>'placedAt')::timestamptz;
  order_lines jsonb;
  subtotal_cents bigint;
  total_cents bigint;
  discount int := (p_data->>'discountCents')::int;
  tax int := (p_data->>'taxCents')::int;
  tip int := (p_data->>'tipCents')::int;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  perform bakery.lock_booking_capacity(p_workspace);
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,208));
  select * into saved from bakery.manual_orders where order_id=p_id;
  if found then
    if saved.workspace<>p_workspace or saved.primary_input<>p_data then
      raise exception 'This manual order reference is already used' using errcode='23505';
    end if;
    return p_id;
  end if;
  if pickup is null or pickup<=now() or placed is null or placed>now()+interval '5 minutes' or placed>=pickup
    or jsonb_typeof(p_data->'items') is distinct from 'array' or jsonb_array_length(p_data->'items') not between 1 and 50
    or discount is null or tip is null or discount<0 or tip<0 or tax<0
    then raise exception 'Check the order dates and prices' using errcode='23514'; end if;

  if exists(select 1 from jsonb_array_elements(p_data->'items') item
    where coalesce(length(trim(item->>'label')),0) not between 1 and 100
      or coalesce((item->>'quantity')::int,0) not between 1 and 1000
      or coalesce((item->>'unitCents')::int,0) not between 1 and 100000000)
    then raise exception 'Enter valid items and unit prices' using errcode='23514'; end if;
  select sum((item->>'quantity')::bigint*(item->>'unitCents')::bigint),
    jsonb_agg(item || jsonb_build_object('id','manual-' || position::text,'mapping',null) order by position)
    into subtotal_cents,order_lines from jsonb_array_elements(p_data->'items') with ordinality as l(item,position);
  total_cents:=subtotal_cents-discount+coalesce(tax,0)+tip;
  if subtotal_cents>100000000 or discount>subtotal_cents or total_cents not between 1 and 100000000
    then raise exception 'Check the order total' using errcode='23514'; end if;

  perform bakery.validate_manual_pickup(p_workspace,p_id,chosen_window,pickup,order_lines,confirmed);
  insert into bakery.orders(id,workspace,window_id,buyer,email,pickup_at,items,total,test,status,manual_confirmed_at)
    values(p_id,p_workspace,chosen_window,p_data->>'buyer',p_data->>'email',pickup,order_lines,total_cents,false,'held',
      case when confirmed then clock_timestamp() end);
  insert into bakery.manual_orders(workspace,order_id,actor,channel,placed_at,phone,instructions,internal_note,
    subtotal,tax_cents,discount_cents,tip_cents,primary_input)
    values(p_workspace,p_id,p_actor,p_data->>'channel',placed,p_data->>'phone',p_data->>'instructions',p_data->>'note',
      subtotal_cents,tax,discount,tip,p_data);
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'manual_order_created',p_id::text);
  return p_id;
end;
$$;

create or replace function public.bakery_change_manual_order(
  p_workspace uuid,p_actor uuid,p_id uuid,p_revision int,p_action text,p_data jsonb
)
returns boolean language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  m bakery.manual_orders;
  method text := p_data->>'method';
  reference text := p_data->>'reference';
  received timestamptz := (p_data->>'receivedAt')::timestamptz;
  pickup timestamptz := (p_data->>'pickup')::timestamptz;
  reason text := trim(p_data->>'reason');
  chosen_window uuid := (p_data->>'windowId')::uuid;
  assignments jsonb := p_data->'variants';
  order_lines jsonb;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  perform bakery.lock_booking_capacity(p_workspace);
  select * into o from bakery.orders where workspace=p_workspace and id=p_id for update;
  if not found then return false; end if;
  select * into m from bakery.manual_orders where workspace=p_workspace and order_id=p_id for update;
  if not found then return false; end if;

  if p_action='record_payment' and m.payment_method is not null then
    return o.total=(p_data->>'amount')::int and m.payment_method=method and m.received_at=received
      and m.payment_reference is not distinct from reference;
  end if;
  if p_action='confirm' and o.manual_confirmed_at is not null and o.cancelled_at is null then return true; end if;

  if p_action='cancel' and o.cancelled_at is not null then return m.cancellation_reason=reason; end if;
  if p_action='reschedule' then
    -- Older clients leave absent window choices unchanged. An explicit null means independent pickup.
    if not (p_data ? 'windowId') then chosen_window:=o.window_id; end if;
    order_lines:=o.items;
    if chosen_window is null then
      select jsonb_agg(line-'variantId' order by ord) into order_lines
      from jsonb_array_elements(o.items) with ordinality as raw(line,ord);
    elsif assignments is not null then
      if jsonb_typeof(assignments) is distinct from 'object'
        or (select count(*) from jsonb_object_keys(assignments)) <> jsonb_array_length(o.items)
        or exists (select 1 from jsonb_array_elements(o.items) line where assignments->>(line->>'id') is null)
        then raise exception 'Select a storefront product for every item' using errcode='23514'; end if;
      select jsonb_agg(line || jsonb_build_object('variantId',assignments->>(line->>'id'),'mapping',
          case when line->>'variantId'=assignments->>(line->>'id') then line->'mapping' end)
        order by ord) into order_lines
      from jsonb_array_elements(o.items) with ordinality as raw(line,ord);
    end if;
    if o.cancelled_at is null and o.picked_up_at is null and o.pickup_at=pickup
      and o.window_id is not distinct from chosen_window and o.items=order_lines then return true; end if;
  end if;
  if o.kitchen_revision<>p_revision or o.cancelled_at is not null or o.picked_up_at is not null then return false; end if;

  if p_action='record_payment' then
    if o.status<>'held' or method is null or method not in ('cash','external')
      or (p_data->>'amount')::int is distinct from o.total or received is null or received>now()+interval '5 minutes'
      or (method='external' and coalesce(length(trim(reference)),0) not between 1 and 100)
      then raise exception 'Enter the actual payment that matches the order total' using errcode='23514'; end if;
    if o.manual_confirmed_at is null and o.pickup_at>clock_timestamp() then
      perform bakery.validate_manual_pickup(p_workspace,p_id,o.window_id,o.pickup_at,o.items,true);
    end if;
    if not public.bakery_record_money(p_workspace,p_actor,p_id,jsonb_build_object(
      'category',case when method='cash' then 'cash_sale' else 'other_sale' end,
      'day',(received at time zone 'America/New_York')::date,
      'cents',o.total,'taxCents',m.tax_cents,'memo','Manual order sale','sourceReference',p_id::text
    )) then raise exception 'This payment conflicts with a financial record' using errcode='23505'; end if;
    update bakery.manual_orders set payment_method=method,payment_reference=reference,received_at=received where order_id=p_id;
    update bakery.orders set status='paid',payment_updated_at=received,kitchen_revision=kitchen_revision+1,
      manual_confirmed_at=coalesce(manual_confirmed_at,clock_timestamp()) where id=p_id;
  elsif p_action='confirm' then
    if o.status<>'held' or o.pickup_at<=now() then raise exception 'Choose a future pickup to confirm this order' using errcode='23514'; end if;
    perform bakery.validate_manual_pickup(p_workspace,p_id,o.window_id,o.pickup_at,o.items,true);
    update bakery.orders set manual_confirmed_at=clock_timestamp(),kitchen_revision=kitchen_revision+1 where id=p_id;
  elsif p_action='reschedule' then
    if pickup is null or pickup<=now() then raise exception 'Choose a future pickup time' using errcode='23514'; end if;
    perform bakery.validate_manual_pickup(p_workspace,p_id,chosen_window,pickup,order_lines,o.manual_confirmed_at is not null);
    update bakery.orders set pickup_at=pickup,window_id=chosen_window,items=order_lines,kitchen_revision=kitchen_revision+1 where id=p_id;
  elsif p_action='cancel' then
    if coalesce(length(reason),0) not between 3 and 240 then
      raise exception 'Enter a reason for canceling pickup' using errcode='23514'; end if;
    update bakery.manual_orders set cancellation_reason=reason where order_id=p_id;
    update bakery.orders set cancelled_at=clock_timestamp(),kitchen_revision=kitchen_revision+1,
      status=case when status='held' then 'cancelled' else status end where id=p_id;
  else
    raise exception 'Invalid manual order action' using errcode='23514';
  end if;
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'manual_order_' || p_action,p_id::text);
  return true;
end;
$$;

create or replace function public.bakery_import_square_pickup(p_workspace uuid,p_id uuid,p_data jsonb,p_payment jsonb,p_event text default null)
returns text language plpgsql set search_path = '' as $$
begin
  perform bakery.lock_booking_capacity(p_workspace);
  insert into bakery.orders(id,workspace,buyer,email,pickup_at,items,total,test,status,input)
    values (p_id,p_workspace,p_data->>'buyer',p_data->>'email',(p_data->>'pickup')::timestamptz,
      p_data->'items',(p_data->>'amount')::int,(p_data->>'test')::boolean,'paying',p_data)
    on conflict (id) do nothing;
  if not exists(select 1 from bakery.orders where id=p_id and workspace=p_workspace and window_id is null
    and input->>'squareOrderId'=p_data->>'squareOrderId' and test=(p_data->>'test')::boolean)
    then raise exception 'Square order conflicts with an existing checkout' using errcode='23505'; end if;
  return public.bakery_apply_payment(p_workspace,p_id,p_payment,p_event);
end;
$$;

create or replace function public.bakery_apply_square_fulfillment(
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
  perform bakery.lock_booking_capacity(p_workspace);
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
    or (pickup<>o.pickup_at and pickup>clock_timestamp() and fulfillment<>'COMPLETED' and exists(
      select 1 from bakery.windows w join bakery.slots s on s.window_id=w.id
      where w.workspace=p_workspace and w.state='open' and s.pickup_at=pickup
        and s.capacity<=bakery.pickup_units_used(p_workspace,pickup,clock_timestamp(),o.id)
    ))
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
