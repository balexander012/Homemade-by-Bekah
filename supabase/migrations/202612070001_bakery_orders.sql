create schema bakery;
revoke all on schema bakery from public, anon, authenticated;

create table bakery.windows (
  id uuid primary key default gen_random_uuid(),
  workspace uuid not null references public.workspaces,
  label text not null check (length(trim(label)) between 1 and 100),
  opens_at timestamptz not null,
  closes_at timestamptz not null check (closes_at > opens_at),
  state text not null default 'draft' check (state in ('draft','open','closed')),
  revision integer not null default 0,
  unique (workspace, id)
);
create unique index one_open_window on bakery.windows(workspace) where state = 'open';

create table bakery.variants (
  window_id uuid not null references bakery.windows,
  id text not null check (length(id) between 1 and 100),
  label text not null check (length(trim(label)) between 1 and 100),
  price integer not null check (price between 1 and 1000000),
  capacity integer not null check (capacity between 0 and 10000),
  sold_out boolean not null default false,
  -- Changes apply to future orders only. Reservations snapshot the mapping.
  mapping jsonb,
  primary key (window_id, id)
);
create table bakery.slots (
  window_id uuid not null references bakery.windows,
  pickup_at timestamptz not null,
  capacity integer not null check (capacity between 0 and 1000),
  primary key (window_id, pickup_at)
);
create table bakery.orders (
  id uuid primary key,
  workspace uuid not null references public.workspaces,
  window_id uuid,
  buyer text not null check (length(trim(buyer)) between 1 and 120),
  email text not null check (length(email) between 3 and 254),
  pickup_at timestamptz not null,
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 50),
  total integer not null check (total > 0),
  test boolean not null,
  status text not null check (status in ('held','paying','paid','failed','expired','cancelled','refunded')),
  expires_at timestamptz,
  payment_id text unique,
  payment_updated_at timestamptz,
  refund integer not null default 0 check (refund between 0 and total),
  refund_reviewed integer not null default 0,
  cancelled_lines jsonb not null default '{}' check (jsonb_typeof(cancelled_lines) = 'object'),
  picked_up_at timestamptz,
  cancelled_at timestamptz,
  input jsonb,
  foreign key (workspace, window_id) references bakery.windows(workspace,id)
);
create index orders_workspace_pickup on bakery.orders(workspace,pickup_at);
create index orders_window_status on bakery.orders(window_id,status,expires_at);
create table bakery.stock (
  workspace uuid not null references public.workspaces,
  key text not null,
  quantity numeric not null check (quantity between 0 and 100000000),
  revision integer not null default 0,
  primary key (workspace,key)
);
create table bakery.events (
  id text primary key,
  handled_at timestamptz not null default now()
);
create table bakery.outbox (
  id uuid primary key default gen_random_uuid(),
  workspace uuid not null references public.workspaces,
  kind text not null check (kind in ('paid_order','orders_open')),
  reference uuid not null,
  status text not null default 'pending' check (status in ('pending','sending','sent','failed','review','skipped')),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  provider_id text,
  unique (workspace,kind,reference)
);
create table bakery.audit (
  id bigint generated always as identity primary key,
  workspace uuid not null references public.workspaces,
  actor uuid not null,
  action text not null,
  reference text not null,
  at timestamptz not null default now()
);

create function bakery.window_availability(w bakery.windows)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id',w.id,'label',w.label,'opensAt',w.opens_at,'closesAt',w.closes_at,
    'revision',w.revision,'open',w.state='open' and now()>=w.opens_at and now()<w.closes_at,
    'variants',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',v.id,'label',v.label,'price',v.price,
        'available',w.state='open' and now()>=w.opens_at and now()<w.closes_at
          and not v.sold_out and v.capacity > coalesce((
            select sum((line->>'quantity')::int - coalesce((o.cancelled_lines->>(line->>'id'))::int,0))
            from bakery.orders o cross join lateral jsonb_array_elements(o.items) line
            where o.window_id=w.id and not o.test and line->>'id'=v.id
              and (o.status='paying' or (o.cancelled_at is null and
                (o.status in ('paid','refunded') or (o.status='held' and o.expires_at>now()))))
          ),0)
      ) order by v.label,v.id) from bakery.variants v where v.window_id=w.id
    ),'[]'::jsonb),
    'slots',coalesce((
      select jsonb_agg(s.pickup_at order by s.pickup_at)
      from bakery.slots s where s.window_id=w.id and s.pickup_at>now()
        and s.capacity>(select count(*) from bakery.orders o where o.window_id=w.id and not o.test
          and o.pickup_at=s.pickup_at and (o.status='paying' or (o.cancelled_at is null and (
            (o.status='held' and o.expires_at>now()) or
            (o.status in ('paid','refunded') and exists(select 1 from jsonb_array_elements(o.items) i
              where (i->>'quantity')::int>coalesce((o.cancelled_lines->>(i->>'id'))::int,0)))))))
    ),'[]'::jsonb)
  );
$$;

create function public.bakery_availability(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce((select bakery.window_availability(w) from bakery.windows w
    where w.workspace=p_workspace and w.state='open' and now()>=w.opens_at and now()<w.closes_at),
    '{"open":false,"variants":[],"slots":[]}'::jsonb);
$$;

create function public.bakery_snapshot(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'orders',coalesce((select jsonb_agg(to_jsonb(o)-'input'-'email' order by o.pickup_at,o.id)
      from bakery.orders o where o.workspace=p_workspace and not o.test and
        ((o.status='paid' and (o.picked_up_at is null or o.picked_up_at>now()-interval '14 days'))
          or (o.status in ('refunded','cancelled','paying') and o.pickup_at > now()-interval '14 days'))),'[]'::jsonb),
    'windows',coalesce((select jsonb_agg(to_jsonb(w) || jsonb_build_object(
      'variants',coalesce((select jsonb_agg(to_jsonb(v) order by v.label,v.id) from bakery.variants v where v.window_id=w.id),'[]'::jsonb),
      'slots',coalesce((select jsonb_agg(to_jsonb(s) order by s.pickup_at) from bakery.slots s where s.window_id=w.id),'[]'::jsonb),
      'email',coalesce((select b.status from bakery.outbox b where b.workspace=p_workspace and b.kind='orders_open' and b.reference=w.id),'none'))
      order by w.opens_at desc,w.id) from bakery.windows w where w.workspace=p_workspace),'[]'::jsonb),
    'stock',coalesce((select jsonb_agg(to_jsonb(s) order by s.key) from bakery.stock s where s.workspace=p_workspace),'[]'::jsonb)
  );
$$;

create function public.bakery_manage(p_workspace uuid,p_actor uuid,p_action text,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  w bakery.windows;
  target uuid := (p_data->>'windowId')::uuid;
  at_time timestamptz := (p_data->>'pickupAt')::timestamptz;
  reference_id text;
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  if p_action='pickup' or p_action='resolve_refund' then
    if p_action='pickup' then
      update bakery.orders set picked_up_at=coalesce(picked_up_at,clock_timestamp())
        where workspace=p_workspace and id=(p_data->>'orderId')::uuid and not test and cancelled_at is null
          and (status='paid' or (status='refunded' and refund_reviewed=refund))
          and exists(select 1 from jsonb_array_elements(items) i
            where (i->>'quantity')::int>coalesce((cancelled_lines->>(i->>'id'))::int,0));
    else
      -- Confirm exact cancelled sales units after reviewing the partial refund.
      update bakery.orders o set cancelled_lines=p_data->'cancelled',refund_reviewed=refund
        where workspace=p_workspace and id=(p_data->>'orderId')::uuid
          and status in ('paid','refunded') and not test and picked_up_at is null and cancelled_at is null and refund=(p_data->>'refund')::int and refund>0
          and (select count(*) from jsonb_object_keys(p_data->'cancelled'))=jsonb_array_length(o.items)
          and not exists (
            select 1 from jsonb_each_text(p_data->'cancelled') c
            where not exists(select 1 from jsonb_array_elements(o.items) i
              where i->>'id'=c.key and c.value::int between 0 and (i->>'quantity')::int));
    end if;
    if not found then raise exception 'Order is no longer eligible' using errcode='23514'; end if;
    reference_id := p_data->>'orderId';
  elsif p_action='stock' then
    if (p_data->>'revision')::int=-1 then
      insert into bakery.stock(workspace,key,quantity) values (p_workspace,p_data->>'key',(p_data->>'quantity')::numeric)
        on conflict do nothing;
    else
      update bakery.stock set quantity=(p_data->>'quantity')::numeric,revision=revision+1
        where workspace=p_workspace and key=p_data->>'key' and revision=(p_data->>'revision')::int;
    end if;
    if not found then raise exception 'Stock has since changed' using errcode='40001'; end if;
    reference_id := p_data->>'key';
  elsif p_action='create_window' then
    insert into bakery.windows(workspace,label,opens_at,closes_at)
      values (p_workspace,p_data->>'label',(p_data->>'opensAt')::timestamptz,(p_data->>'closesAt')::timestamptz)
      returning id::text into reference_id;
  else
    select * into w from bakery.windows where workspace=p_workspace and id=target for update;
    if not found or w.revision is distinct from (p_data->>'revision')::int then
      raise exception 'This ordering window changed. Refresh and try again.' using errcode='40001';
    end if;
    reference_id := target::text;
    if p_action in ('open','notify') then
      if w.closes_at<=clock_timestamp() or not exists(select 1 from bakery.variants where window_id=w.id and capacity>0 and not sold_out)
        or not exists(select 1 from bakery.slots where window_id=w.id and pickup_at>clock_timestamp() and capacity>0)
        then raise exception 'Set a future cutoff, an available item and a pickup slot first' using errcode='23514'; end if;
      update bakery.windows set state='open' where id=w.id;
      if p_action='notify' then
        if w.opens_at>clock_timestamp() then raise exception 'The window is scheduled for later' using errcode='23514'; end if;
        insert into bakery.outbox(workspace,kind,reference) values (p_workspace,'orders_open',w.id)
          on conflict (workspace,kind,reference) do nothing;
      end if;
    elsif p_action='close' then
      update bakery.windows set state='closed' where id=w.id;
    elsif p_action='edit_window' then
      update bakery.windows set label=p_data->>'label',opens_at=(p_data->>'opensAt')::timestamptz,
        closes_at=(p_data->>'closesAt')::timestamptz where id=w.id;
    elsif p_action='availability' then
      update bakery.variants set sold_out=(p_data->>'soldOut')::boolean where window_id=w.id and id=p_data->>'variantId';
      if not found then raise exception 'Item not found' using errcode='23514'; end if;
    elsif p_action='variant' then
      if exists (select 1 from jsonb_array_elements(coalesce(p_data->'mapping'->'parts','[]')) p
        where not exists(select 1 from public.recipe_versions r where r.workspace_id=p_workspace and r.id=(p->>'versionId')::uuid))
      then raise exception 'Recipe is not in this kitchen' using errcode='23514'; end if;
      insert into bakery.variants(window_id,id,label,price,capacity,mapping)
        values (w.id,p_data->>'variantId',p_data->>'label',(p_data->>'price')::int,(p_data->>'capacity')::int,p_data->'mapping')
      on conflict (window_id,id) do update set label=excluded.label,price=excluded.price,capacity=excluded.capacity,mapping=excluded.mapping;
    elsif p_action='slot' then
      if at_time<w.opens_at then raise exception 'Pickup must follow the start of ordering' using errcode='23514'; end if;
      insert into bakery.slots(window_id,pickup_at,capacity) values (w.id,at_time,(p_data->>'capacity')::int)
        on conflict(window_id,pickup_at) do update set capacity=excluded.capacity;
    else
      raise exception 'Unknown dashboard action' using errcode='22023';
    end if;
    update bakery.windows set revision=revision+1 where id=w.id;
  end if;
  insert into bakery.audit(workspace,actor,action,reference) values (p_workspace,p_actor,p_action,reference_id);
end;
$$;

-- A window lock serializes reservations and admin changes. Paying orders have
-- no expiry: a timeout is not proof that an external payment failed.
create function public.bakery_reserve(p_workspace uuid,p_id uuid,p_window uuid,p_data jsonb)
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
  used integer;
begin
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
  if not found or pickup<=clock_timestamp() or slot.capacity <= (
    select count(*) from bakery.orders o where o.window_id=w.id and o.pickup_at=pickup and not o.test
      and (o.status='paying' or (o.cancelled_at is null and (
        (o.status='held' and o.expires_at>clock_timestamp()) or
        (o.status in ('paid','refunded') and exists(select 1 from jsonb_array_elements(o.items) i
          where (i->>'quantity')::int>coalesce((o.cancelled_lines->>(i->>'id'))::int,0)))))))
    then raise exception 'Pickup time is no longer available' using errcode='23514'; end if;
  for selection in select key id,value::integer quantity from jsonb_each_text(p_data->'items') loop
    select * into v from bakery.variants where window_id=w.id and id=selection.id;
    if not found or v.sold_out or selection.quantity not between 1 and 1000 then
      raise exception 'Item is unavailable' using errcode='23514'; end if;
    select coalesce(sum((item->>'quantity')::int-coalesce((o.cancelled_lines->>selection.id)::int,0)),0) into used
      from bakery.orders o cross join lateral jsonb_array_elements(o.items) item where o.window_id=w.id and not o.test
      and item->>'id'=selection.id and (o.status='paying' or (o.cancelled_at is null and
          (o.status in ('paid','refunded') or (o.status='held' and o.expires_at>clock_timestamp()))));
    if v.capacity-used<selection.quantity then raise exception 'Item is sold out' using errcode='23514'; end if;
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

create function public.bakery_begin_payment(p_workspace uuid,p_id uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  w bakery.windows;
begin
  select * into o from bakery.orders where id=p_id and workspace=p_workspace;
  if not found or o.window_id is null then raise exception 'Reservation not found' using errcode='23514'; end if;
  select * into w from bakery.windows where id=o.window_id for update;
  select * into o from bakery.orders where id=p_id for update;
  if o.status='held' then
    if o.cancelled_at is not null or o.expires_at<=clock_timestamp() or w.state<>'open' or clock_timestamp()>=w.closes_at or clock_timestamp()>=o.pickup_at
      or not exists(select 1 from bakery.slots where window_id=w.id and pickup_at=o.pickup_at and capacity>0)
      or exists(select 1 from jsonb_array_elements(o.items) i join bakery.variants v
        on v.window_id=w.id and v.id=i->>'id' where v.sold_out or v.capacity=0)
      then raise exception 'Reservation is no longer available' using errcode='23514'; end if;
    update bakery.orders set status='paying' where id=o.id returning * into o;
  end if;
  return jsonb_build_object('id',o.id,'amount',o.total,'status',o.status,'idempotencyKey',o.id);
end;
$$;

-- Existing PHP source can register a durable server-side snapshot before
-- reconciling its payment. It must supply trusted checkout quantities and amount.
create function public.bakery_register_order(p_workspace uuid,p_id uuid,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  insert into bakery.orders(id,workspace,buyer,email,pickup_at,items,total,test,status,input)
    values(p_id,p_workspace,p_data->>'buyer',p_data->>'email',(p_data->>'pickup')::timestamptz,
      p_data->'items',(p_data->>'amount')::int,(p_data->>'test')::boolean,'paying',p_data)
    on conflict (id) do nothing;
  if not exists(select 1 from bakery.orders where id=p_id and workspace=p_workspace and window_id is null and input=p_data)
    then raise exception 'Order reference was already registered with different details' using errcode='23505'; end if;
end;
$$;

create function public.bakery_apply_payment(p_workspace uuid,p_id uuid,p_payment jsonb,p_event text default null)
returns text language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  next_status text := p_payment->>'status';
  refunded int := (p_payment->>'refund')::int;
  stamp timestamptz := (p_payment->>'updatedAt')::timestamptz;
begin
  select * into o from bakery.orders where id=p_id and workspace=p_workspace for update;
  if not found then return 'unlinked'; end if;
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

-- The trusted storefront can confirm cancellation without changing the
-- payment lifecycle. A paying reservation stays held until Square resolves it.
create function public.bakery_cancel_fulfillment(p_workspace uuid,p_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  update bakery.orders set cancelled_at=coalesce(cancelled_at,clock_timestamp())
    where id=p_id and workspace=p_workspace and picked_up_at is null;
  if not found then raise exception 'Order cannot be cancelled for pickup' using errcode='23514'; end if;
end;
$$;

create function public.bakery_pending_jobs(p_workspace uuid,p_paid boolean default true,p_broadcast boolean default true)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at),'[]'::jsonb)
  from (select * from bakery.outbox where workspace=p_workspace and ((kind='paid_order' and p_paid) or (kind='orders_open' and p_broadcast))
    and (status in ('pending','failed') or (status='sending' and updated_at<now()-interval '2 minutes'))
    order by updated_at limit 20) q;
$$;

create function public.bakery_job_step(p_workspace uuid,p_id uuid,p_expected text,p_next text,p_provider text default null)
returns boolean language plpgsql set search_path = '' as $$
begin
  update bakery.outbox set status=p_next,provider_id=case when kind='orders_open' and p_next='failed' then null else coalesce(p_provider,provider_id) end,updated_at=clock_timestamp()
    where workspace=p_workspace and id=p_id and status=p_expected;
  return found;
end;
$$;

create table bakery.reconcile_checkpoints (
  workspace uuid primary key references public.workspaces,
  checked_through timestamptz not null
);
create function public.bakery_reconcile_checkpoint(p_workspace uuid,p_until timestamptz)
returns timestamptz language plpgsql set search_path = '' as $$
begin
  if p_until is not null then
    insert into bakery.reconcile_checkpoints(workspace,checked_through) values (p_workspace,p_until)
      on conflict (workspace) do update set checked_through=greatest(bakery.reconcile_checkpoints.checked_through,excluded.checked_through);
  end if;
  return (select checked_through from bakery.reconcile_checkpoints where workspace=p_workspace);
end;
$$;

create table bakery.pending_subscriptions (
  workspace uuid not null references public.workspaces,
  email_key text not null,
  email text,
  token_hash text unique,
  requested_at timestamptz not null default now(),
  primary key (workspace,email_key)
);
create function public.bakery_subscription_request(p_workspace uuid,p_email text,p_email_key text,p_hash text)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text,602));
  delete from bakery.pending_subscriptions where workspace=p_workspace and requested_at<now()-interval '1 hour';
  if (select count(*) from bakery.pending_subscriptions where workspace=p_workspace)>=30 then return false; end if;
  insert into bakery.pending_subscriptions(workspace,email_key,email,token_hash)
    values(p_workspace,p_email_key,p_email,p_hash) on conflict do nothing;
  return found;
end;
$$;
create function public.bakery_subscription_confirm(p_workspace uuid,p_hash text)
returns text language plpgsql set search_path = '' as $$
declare address text;
begin
  select email into address from bakery.pending_subscriptions where workspace=p_workspace and token_hash=p_hash
    and requested_at>now()-interval '1 hour' for update;
  if found then update bakery.pending_subscriptions set email=null,token_hash=null where token_hash=p_hash; end if;
  return address;
end;
$$;
create function public.bakery_subscription_cleanup(p_workspace uuid)
returns void language sql set search_path = '' as $$
  delete from bakery.pending_subscriptions where workspace=p_workspace and requested_at<now()-interval '1 hour';
$$;

create table bakery.push_devices (
  workspace uuid not null references public.workspaces,
  endpoint text not null,
  actor uuid not null references auth.users on delete cascade,
  subscription jsonb not null,
  updated_at timestamptz not null default now(),
  primary key(workspace,endpoint)
);
create function public.bakery_push_device(p_workspace uuid,p_actor uuid,p_subscription jsonb,p_remove boolean)
returns void language plpgsql set search_path = '' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  if p_remove then
    delete from bakery.push_devices where workspace=p_workspace and actor=p_actor and endpoint=p_subscription->>'endpoint';
  else
    insert into bakery.push_devices(workspace,endpoint,actor,subscription)
      values(p_workspace,p_subscription->>'endpoint',p_actor,p_subscription)
      on conflict(workspace,endpoint) do update set actor=excluded.actor,subscription=excluded.subscription,updated_at=clock_timestamp();
  end if;
end;
$$;
create function public.bakery_alert_target(p_workspace uuid,p_reference uuid,p_actor uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('pending',exists(select 1 from bakery.orders where id=p_reference and workspace=p_workspace
    and not test and status='paid' and picked_up_at is null and cancelled_at is null),'subscription',(
      select d.subscription from bakery.push_devices d join public.workspace_members m
        on m.workspace_id=d.workspace and m.user_id=d.actor
      where d.workspace=p_workspace and d.actor=p_actor order by d.updated_at desc limit 1));
$$;

revoke all on all functions in schema bakery from public, anon, authenticated;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like 'bakery\_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end;
$$;
grant usage on schema bakery to service_role;
grant select,insert,update on all tables in schema bakery to service_role;
grant usage,select on all sequences in schema bakery to service_role;
grant execute on all functions in schema bakery to service_role;
