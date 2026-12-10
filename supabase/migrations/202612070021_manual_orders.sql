alter table bakery.orders
  add unique (workspace,id),
  add column manual_confirmed_at timestamptz check (manual_confirmed_at is null or (window_id is null and not test));

create table bakery.manual_orders (
  workspace uuid not null,
  order_id uuid primary key,
  actor uuid not null references auth.users,
  channel text not null check (channel in ('facebook','instagram','text','phone','in_person','other')),
  placed_at timestamptz not null,
  phone text,
  instructions text,
  internal_note text,
  subtotal integer not null check (subtotal>0),
  tax_cents integer check (tax_cents>=0),
  discount_cents integer not null check (discount_cents>=0),
  tip_cents integer not null check (tip_cents>=0),
  payment_method text check (payment_method in ('cash','external')),
  payment_reference text,
  received_at timestamptz,
  cancellation_reason text,
  primary_input jsonb not null,
  check ((payment_method is null)=(received_at is null)),
  check (payment_method is distinct from 'external' or payment_reference is not null),
  foreign key (workspace,order_id) references bakery.orders(workspace,id)
);
create unique index bakery_external_order_payment on bakery.manual_orders(workspace,lower(payment_reference))
  where payment_method='external';
alter table bakery.manual_orders enable row level security;
revoke all on bakery.manual_orders from public,anon,authenticated;
grant select,insert,update on bakery.manual_orders to service_role;

-- A manual order shares the bakery production pipeline. Its payment is never
-- represented as a Square payment or attached to a Square order by reference.
create function public.bakery_create_manual_order(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  saved bakery.manual_orders;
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

  insert into bakery.orders(id,workspace,buyer,email,pickup_at,items,total,test,status,manual_confirmed_at)
    values(p_id,p_workspace,p_data->>'buyer',p_data->>'email',pickup,order_lines,total_cents,false,'held',
      case when (p_data->>'confirmed')::boolean then clock_timestamp() end);
  insert into bakery.manual_orders(workspace,order_id,actor,channel,placed_at,phone,instructions,internal_note,
    subtotal,tax_cents,discount_cents,tip_cents,primary_input)
    values(p_workspace,p_id,p_actor,p_data->>'channel',placed,p_data->>'phone',p_data->>'instructions',p_data->>'note',
      subtotal_cents,tax,discount,tip,p_data);
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'manual_order_created',p_id::text);
  return p_id;
end;
$$;

create function public.bakery_change_manual_order(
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
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into o from bakery.orders where workspace=p_workspace and id=p_id for update;
  if not found then return false; end if;
  select * into m from bakery.manual_orders where workspace=p_workspace and order_id=p_id for update;
  if not found then return false; end if;

  if p_action='record_payment' and m.payment_method is not null then
    return o.total=(p_data->>'amount')::int and m.payment_method=method and m.received_at=received
      and m.payment_reference is not distinct from reference;
  end if;
  if p_action='confirm' and o.manual_confirmed_at is not null and o.cancelled_at is null then return true; end if;
  if p_action='reschedule' and o.cancelled_at is null and o.picked_up_at is null and o.pickup_at=pickup then return true; end if;
  if p_action='cancel' and o.cancelled_at is not null then return m.cancellation_reason=reason; end if;
  if o.kitchen_revision<>p_revision or o.cancelled_at is not null or o.picked_up_at is not null then return false; end if;

  if p_action='record_payment' then
    if o.status<>'held' or method is null or method not in ('cash','external')
      or (p_data->>'amount')::int is distinct from o.total or received is null or received>now()+interval '5 minutes'
      or (method='external' and coalesce(length(trim(reference)),0) not between 1 and 100)
      then raise exception 'Enter the actual payment that matches the order total' using errcode='23514'; end if;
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
    update bakery.orders set manual_confirmed_at=clock_timestamp(),kitchen_revision=kitchen_revision+1 where id=p_id;
  elsif p_action='reschedule' then
    if pickup is null or pickup<=now() then raise exception 'Choose a future pickup time' using errcode='23514'; end if;
    update bakery.orders set pickup_at=pickup,kitchen_revision=kitchen_revision+1 where id=p_id;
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

revoke all on function public.bakery_create_manual_order(uuid,uuid,uuid,jsonb),
  public.bakery_change_manual_order(uuid,uuid,uuid,int,text,jsonb) from public,anon,authenticated;
grant execute on function public.bakery_create_manual_order(uuid,uuid,uuid,jsonb),
  public.bakery_change_manual_order(uuid,uuid,uuid,int,text,jsonb) to service_role;

create or replace function public.bakery_order_history(p_workspace uuid,p_filter jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with eligible as (
    select o.id,o.buyer,o.pickup_at,o.picked_up_at,o.cancelled_at,o.total,o.refund,o.status,o.items,
      coalesce(case when o.square_fulfillment_state='PREPARED' then 'ready' end,o.kitchen_state) as kitchen_state,
      o.kitchen_revision,o.square_fulfillment_state,o.refund_reviewed,o.cancelled_lines,
      o.input->>'squareOrderId' as square_order_id,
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
    'square_order_id',o.input->>'squareOrderId','provider',d.details,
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
      and not exists(select 1 from bakery.manual_orders m where m.workspace=p_workspace and m.order_id=o.id);
  if not found then raise exception 'Order cannot be cancelled for pickup' using errcode='23514'; end if;
end;
$$;

create or replace function public.bakery_snapshot(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'orders',coalesce((select jsonb_agg(to_jsonb(o)-'input'-'email' order by o.pickup_at,o.id)
      from bakery.orders o where o.workspace=p_workspace and not o.test and
        (((o.status='paid' or o.status='held' and o.manual_confirmed_at is not null) and (o.picked_up_at is null or o.picked_up_at>now()-interval '14 days'))
          or (o.status in ('refunded','cancelled','paying') and o.pickup_at > now()-interval '14 days'))),'[]'::jsonb),
    'windows',coalesce((select jsonb_agg(to_jsonb(w) || jsonb_build_object(
      'variants',coalesce((select jsonb_agg(to_jsonb(v) order by v.label,v.id) from bakery.variants v where v.window_id=w.id),'[]'::jsonb),
      'slots',coalesce((select jsonb_agg(to_jsonb(s) order by s.pickup_at) from bakery.slots s where s.window_id=w.id),'[]'::jsonb),
      'email',coalesce((select b.status from bakery.outbox b where b.workspace=p_workspace and b.kind='orders_open' and b.reference=w.id),'none'))
      order by w.opens_at desc,w.id) from bakery.windows w where w.workspace=p_workspace),'[]'::jsonb),
    'stock',coalesce((select jsonb_agg(to_jsonb(s) order by s.key) from bakery.stock s where s.workspace=p_workspace),'[]'::jsonb)
  );
$$;



create or replace function bakery.refresh_production_requirements(p_order bakery.orders)
returns void language plpgsql set search_path = '' as $$
declare
  active_order boolean := not p_order.test and p_order.cancelled_at is null and
    (p_order.status='paid' or p_order.status='held' and p_order.manual_confirmed_at is not null or p_order.status='refunded' and p_order.refund_reviewed=p_order.refund);
begin
  with desired as (
    select line->>'id' as line_id,(part->>'versionId')::uuid as version_id,
      sum((part->>'units')::int * greatest(0,(line->>'quantity')::int-coalesce((p_order.cancelled_lines->>(line->>'id'))::int,0)))::int as units
    from jsonb_array_elements(p_order.items) line
    cross join lateral jsonb_array_elements(line->'mapping'->'parts') part
    where active_order and p_order.picked_up_at is null
      and exists(select 1 from public.recipe_approvals approval where approval.workspace_id=p_order.workspace
        and approval.version_id=(part->>'versionId')::uuid)
    group by line->>'id',part->>'versionId'
  ), existing as (
    select r.line_id,r.version_id from bakery.production_requirements r
    where r.workspace=p_order.workspace and r.order_id=p_order.id
  ), rows_to_save as (
    select coalesce(d.line_id,e.line_id) as line_id,coalesce(d.version_id,e.version_id) as version_id,
      coalesce(d.units,0) as units
    from desired d full join existing e using(line_id,version_id)
  )
  insert into bakery.production_requirements as r(workspace,order_id,line_id,version_id,pickup_at,units_required)
    select p_order.workspace,p_order.id,line_id,version_id,p_order.pickup_at,units from rows_to_save
  on conflict (workspace,order_id,line_id,version_id) do update set
    units_required=excluded.units_required,pickup_at=excluded.pickup_at,revision=r.revision+1,
    needs_review=r.needs_review or exists(select 1 from bakery.production_batches b
      where b.workspace=r.workspace and b.requirement=r.id and (
        b.status in ('planned','active') or (p_order.picked_up_at is null and b.status='complete')
      ))
  where (r.pickup_at,r.units_required) is distinct from (excluded.pickup_at,excluded.units_required);
end;
$$;


drop trigger track_bakery_production on bakery.orders;
create trigger track_bakery_production after insert or update of items,pickup_at,status,refund_reviewed,cancelled_lines,
  cancelled_at,picked_up_at,manual_confirmed_at on bakery.orders
  for each row execute function bakery.track_production_requirements();

create or replace function public.bakery_map_pickup_line(p_workspace uuid,p_actor uuid,p_order uuid,p_line text,p_mapping jsonb)
returns void language plpgsql set search_path = '' as $$
declare current_order bakery.orders;
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into current_order from bakery.orders
    where workspace=p_workspace and id=p_order and not test and (status in ('paid','refunded') or status='held' and manual_confirmed_at is not null)
      and picked_up_at is null and cancelled_at is null for update;
  if not found or not exists(select 1 from jsonb_array_elements(current_order.items) line
    where line->>'id'=p_line and line->'mapping'='null'::jsonb)
    then raise exception 'Refresh orders before mapping this item' using errcode='40001'; end if;
  if jsonb_array_length(p_mapping->'parts')<1 or exists (
    select 1 from jsonb_array_elements(p_mapping->'parts') part where not exists(
      select 1 from public.recipe_approvals a where a.workspace_id=p_workspace and a.version_id=(part->>'versionId')::uuid))
    then raise exception 'Choose an approved recipe from this kitchen' using errcode='23514'; end if;
  update bakery.orders set items=(
    select jsonb_agg(case when line->>'id'=p_line then jsonb_set(line,'{mapping}',p_mapping) else line end order by ord)
    from jsonb_array_elements(current_order.items) with ordinality as lines(line,ord)
  ) where id=p_order;
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'map_pickup_line',p_order::text || '/' || p_line);
end;
$$;


create or replace function public.bakery_kitchen_order_step(p_workspace uuid,p_actor uuid,p_id uuid,p_revision int,p_next text)
returns boolean language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  update bakery.orders o set kitchen_state=p_next,kitchen_revision=kitchen_revision+1
  where o.id=p_id and o.workspace=p_workspace and not o.test and o.kitchen_revision=p_revision
    and o.picked_up_at is null and o.cancelled_at is null
    and coalesce(o.square_fulfillment_state,'') not in ('PREPARED','COMPLETED','CANCELED','FAILED')
    and (o.status='paid' or o.status='held' and o.manual_confirmed_at is not null or (o.status='refunded' and o.refund_reviewed=o.refund))
    and exists(select 1 from jsonb_array_elements(o.items) line
      where (line->>'quantity')::int>coalesce((o.cancelled_lines->>(line->>'id'))::int,0))
    and ((o.kitchen_state='new' and p_next='preparing') or (o.kitchen_state='preparing' and p_next='ready'));
  if not found then return false; end if;
  insert into bakery.audit(workspace,actor,action,reference) values (p_workspace,p_actor,'kitchen_' || p_next,p_id::text);
  return true;
end;
$$;


create or replace function bakery.track_customer_order_mail()
returns trigger language plpgsql set search_path = '' as $$
declare stamp timestamptz := clock_timestamp();
begin
  if new.test or new.email is null or (new.manual_confirmed_at is null and exists (
    select 1 from bakery.manual_orders m where m.workspace=new.workspace and m.order_id=new.id
  )) then return new; end if;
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
