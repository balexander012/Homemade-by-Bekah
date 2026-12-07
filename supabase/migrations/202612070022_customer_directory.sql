create table bakery.customers (
  workspace uuid not null references public.workspaces,
  id uuid not null default gen_random_uuid(),
  square_id text check (square_id ~ '^[a-zA-Z0-9_-]{1,100}$'),
  name text not null check (length(trim(name)) between 1 and 120),
  email text,
  phone text,
  note text check (length(note)<=500),
  revision int not null default 0,
  last_seen_at timestamptz not null,
  reviewed_at timestamptz,
  primary key(workspace,id),
  unique(workspace,square_id)
);

create table bakery.customer_orders (
  workspace uuid not null,
  order_id uuid not null,
  customer_id uuid not null,
  source text not null check (source in ('square','reviewed')),
  linked_at timestamptz not null default clock_timestamp(),
  primary key(workspace,order_id),
  foreign key (workspace,order_id) references bakery.orders(workspace,id),
  foreign key (workspace,customer_id) references bakery.customers(workspace,id)
);
create index customer_pickup_history on bakery.customer_orders(workspace,customer_id,order_id);
alter table bakery.customers enable row level security;
alter table bakery.customer_orders enable row level security;
revoke all on bakery.customers,bakery.customer_orders from public,anon,authenticated;
grant select,insert,update on bakery.customers to service_role;
grant select,insert on bakery.customer_orders to service_role;

create function bakery.link_verified_square_customer(record bakery.square_order_details)
returns void language plpgsql set search_path = '' as $$
declare
  identity text := record.details->>'customerId';
  order_row bakery.orders;
  customer uuid;
begin
  if record.environment<>'production' or identity is null or identity !~ '^[a-zA-Z0-9_-]{1,100}$' then return; end if;
  select * into order_row from bakery.orders where workspace=record.workspace and id=record.order_id
    and square_order_version=record.order_version and not test and status in ('paid','refunded');
  if not found then return; end if;
  if exists (select 1 from bakery.customer_orders l join bakery.customers c on c.workspace=l.workspace and c.id=l.customer_id
    where l.workspace=record.workspace and l.order_id=record.order_id and c.square_id is distinct from identity) then
    return;
  end if;
  insert into bakery.customers as c(workspace,square_id,name,email,phone,last_seen_at)
    values(record.workspace,identity,order_row.buyer,lower(order_row.email),record.details->>'phone',record.payment_updated_at)
    on conflict (workspace,square_id) do update set
      name=case when c.reviewed_at is null and c.last_seen_at<=excluded.last_seen_at then excluded.name else c.name end,
      email=case when c.reviewed_at is null and c.last_seen_at<=excluded.last_seen_at then coalesce(excluded.email,c.email) else c.email end,
      phone=case when c.reviewed_at is null and c.last_seen_at<=excluded.last_seen_at then coalesce(excluded.phone,c.phone) else c.phone end,
      last_seen_at=greatest(c.last_seen_at,excluded.last_seen_at)
    returning id into customer;
  insert into bakery.customer_orders(workspace,order_id,customer_id,source)
    values(record.workspace,record.order_id,customer,'square')
    on conflict(workspace,order_id) do nothing;
end;
$$;

create function bakery.track_square_customer() returns trigger language plpgsql set search_path = '' as $$
begin
  perform bakery.link_verified_square_customer(new);
  return new;
end;
$$;
create trigger track_square_customer after insert or update on bakery.square_order_details
  for each row execute function bakery.track_square_customer();

-- Backfill only already verified, non-test provider identities.
do $$
declare d bakery.square_order_details;
begin
  for d in select * from bakery.square_order_details where environment='production' loop
    perform bakery.link_verified_square_customer(d);
  end loop;
end;
$$;

create function public.bakery_review_customer_order(p_workspace uuid,p_actor uuid,p_order uuid,p_customer uuid default null)
returns uuid language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  current_customer uuid;
  contact_phone text;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into o from bakery.orders where workspace=p_workspace and id=p_order and not test for update;
  if not found or (o.status not in ('paid','refunded','cancelled') and o.manual_confirmed_at is null
    and not exists(select 1 from bakery.manual_orders where workspace=p_workspace and order_id=p_order))
    then raise exception 'This order is not available in this workspace' using errcode='23514'; end if;
  select customer_id into current_customer from bakery.customer_orders where workspace=p_workspace and order_id=p_order;
  if found then
    if p_customer is not null and p_customer<>current_customer
      then raise exception 'This order already belongs to another customer record' using errcode='40001'; end if;
    return current_customer;
  end if;
  if p_customer is null then
    select coalesce(m.phone,d.details->>'phone') into contact_phone from bakery.orders a
      left join bakery.manual_orders m on m.workspace=a.workspace and m.order_id=a.id
      left join bakery.square_order_details d on d.workspace=a.workspace and d.order_id=a.id
      where a.workspace=p_workspace and a.id=p_order;
    insert into bakery.customers(workspace,name,email,phone,last_seen_at,reviewed_at)
      values(p_workspace,o.buyer,lower(o.email),contact_phone,clock_timestamp(),clock_timestamp()) returning id into p_customer;
  elsif not exists(select 1 from bakery.customers where workspace=p_workspace and id=p_customer) then
    raise exception 'This customer is not available in this workspace' using errcode='23514';
  end if;
  insert into bakery.customer_orders(workspace,order_id,customer_id,source) values(p_workspace,p_order,p_customer,'reviewed');
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'customer_order_linked',p_order::text);
  return p_customer;
end;
$$;

create function public.bakery_update_customer(p_workspace uuid,p_actor uuid,p_id uuid,p_revision int,p_data jsonb)
returns boolean language plpgsql set search_path = '' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  update bakery.customers set name=p_data->>'name',email=lower(p_data->>'email'),phone=p_data->>'phone',
    note=p_data->>'note',reviewed_at=clock_timestamp(),revision=revision+1
    where workspace=p_workspace and id=p_id and revision=p_revision;
  if not found then return false; end if;
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'customer_updated',p_id::text);
  return true;
end;
$$;

create function public.bakery_search_customers(p_workspace uuid,p_search text,p_page int)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(q) order by q.name,q.id),'[]'::jsonb) from (
    select c.id,c.name,c.email,c.phone,c.square_id
    from bakery.customers c where c.workspace=p_workspace
      and (p_search='' or strpos(lower(c.name),lower(p_search))>0 or strpos(c.email,lower(p_search))>0
        or strpos(c.phone,p_search)>0 or strpos(c.square_id,p_search)>0)
    order by c.name,c.id offset (p_page*25) limit 26
  ) q;
$$;

create function public.bakery_customer_details(p_workspace uuid,p_id uuid,p_order uuid default null)
returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(c)-'workspace' || jsonb_build_object(
    'orders',coalesce((select jsonb_agg(to_jsonb(q) order by q.pickup_at desc,q.id) from (
      select o.id,o.pickup_at,o.status,o.total,o.refund,o.picked_up_at,o.cancelled_at,o.manual_confirmed_at,
        (select jsonb_agg(item->>'label') from jsonb_array_elements(o.items) item) as items
      from bakery.customer_orders l join bakery.orders o on o.workspace=l.workspace and o.id=l.order_id
      where l.workspace=c.workspace and l.customer_id=c.id and not o.test order by o.pickup_at desc,o.id limit 25
    ) q),'[]'::jsonb),
    'completed',(select count(*) from bakery.customer_orders l join bakery.orders o on o.workspace=l.workspace and o.id=l.order_id
      where l.workspace=c.workspace and l.customer_id=c.id and not o.test and o.picked_up_at is not null),
    'upcoming',(select count(*) from bakery.customer_orders l join bakery.orders o on o.workspace=l.workspace and o.id=l.order_id
      where l.workspace=c.workspace and l.customer_id=c.id and not o.test and o.pickup_at>=now()
        and o.picked_up_at is null and o.cancelled_at is null
        and (o.status='paid' or o.status='held' and o.manual_confirmed_at is not null
          or o.status='refunded' and o.refund_reviewed=o.refund)),
    'emailConsent',(select e.status from bakery.marketing_contacts e where e.workspace=c.workspace and e.email=c.email),
    'smsConsent',(select s.status from bakery.sms_contacts s where s.workspace=c.workspace and s.phone=c.phone))
  from bakery.customers c where c.workspace=p_workspace and
    (c.id=p_id or p_id is null and p_order is not null and exists(select 1 from bakery.customer_orders l
      where l.workspace=c.workspace and l.customer_id=c.id and l.order_id=p_order));
$$;

revoke all on function bakery.link_verified_square_customer(bakery.square_order_details),bakery.track_square_customer(),
  public.bakery_review_customer_order(uuid,uuid,uuid,uuid),public.bakery_update_customer(uuid,uuid,uuid,int,jsonb),
  public.bakery_search_customers(uuid,text,int),public.bakery_customer_details(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function bakery.link_verified_square_customer(bakery.square_order_details),bakery.track_square_customer(),
  public.bakery_review_customer_order(uuid,uuid,uuid,uuid),public.bakery_update_customer(uuid,uuid,uuid,int,jsonb),
  public.bakery_search_customers(uuid,text,int),public.bakery_customer_details(uuid,uuid,uuid) to service_role;
