create table bakery.inventory_cost_policies (
  workspace uuid primary key references public.workspaces,
  method text not null check(method='moving_weighted_average'),
  approved_by uuid not null references auth.users,
  approved_at timestamptz not null default clock_timestamp()
);
create table bakery.inventory_cost_balances (
  workspace uuid not null,
  item_id uuid not null,
  quantity numeric(18,6) not null check(quantity>=0),
  value_cents numeric(30,12) check(value_cents>=0),
  updated_at timestamptz not null,
  primary key(workspace,item_id),
  foreign key(workspace,item_id) references bakery.inventory_items(workspace,id)
);
create table bakery.inventory_cost_events (
  workspace uuid not null,
  id uuid not null,
  item_id uuid not null,
  movement_id uuid,
  kind text not null check(kind in ('opening','bake','pack','waste','expired','return')),
  amount_cents numeric(30,12) check(amount_cents>=0),
  units numeric(18,6) not null check(units>=0),
  batch_id uuid,
  actor uuid not null references auth.users,
  source_note text,
  occurred_at timestamptz not null,
  primary key(workspace,id),
  unique(workspace,movement_id),
  foreign key(workspace,movement_id) references bakery.inventory_movements(workspace,id),
  foreign key(workspace,item_id) references bakery.inventory_items(workspace,id)
);
create index inventory_cost_event_window on bakery.inventory_cost_events(workspace,occurred_at);

alter table bakery.inventory_cost_policies enable row level security;
alter table bakery.inventory_cost_balances enable row level security;
alter table bakery.inventory_cost_events enable row level security;
revoke all on bakery.inventory_cost_policies,bakery.inventory_cost_balances,bakery.inventory_cost_events from public,anon,authenticated;
grant select,insert on bakery.inventory_cost_policies,bakery.inventory_cost_events to service_role;
grant select,insert,update on bakery.inventory_cost_balances to service_role;

create function public.bakery_approve_cost_policy(p_workspace uuid,p_actor uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  insert into bakery.inventory_cost_policies(workspace,method,approved_by)
    values(p_workspace,'moving_weighted_average',p_actor) on conflict(workspace) do nothing;
end;
$$;

create function public.bakery_open_inventory_cost(
  p_workspace uuid,p_actor uuid,p_id uuid,p_item uuid,p_revision int,p_value bigint,p_note text
)
returns boolean language plpgsql set search_path = '' as $$
declare item bakery.inventory_items; prior bakery.inventory_cost_events;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  if not exists(select 1 from bakery.inventory_cost_policies where workspace=p_workspace)
    then raise exception 'Approve the inventory costing method before recording opening values' using errcode='23514'; end if;
  select * into item from bakery.inventory_items where workspace=p_workspace and id=p_item for update;
  if not found then raise exception 'Inventory item is unavailable' using errcode='23514'; end if;
  select * into prior from bakery.inventory_cost_events where workspace=p_workspace and id=p_id;
  if found then
    return prior.item_id=p_item and prior.kind='opening' and prior.amount_cents=p_value and prior.source_note=p_note;
  end if;
  if item.quantity is null or item.quantity=0 and p_value<>0 or item.revision<>p_revision or p_value<0
    or length(trim(p_note)) not between 3 and 240
    then raise exception 'Verify the current physical count and its source cost before saving' using errcode='40001'; end if;
  if exists(select 1 from bakery.inventory_cost_balances where workspace=p_workspace and item_id=p_item and value_cents is not null)
    then raise exception 'The inventory value is already established for this stock' using errcode='23514'; end if;
  insert into bakery.inventory_cost_events(workspace,id,item_id,kind,amount_cents,units,actor,source_note,occurred_at)
    values(p_workspace,p_id,p_item,'opening',p_value,item.quantity,p_actor,p_note,clock_timestamp());
  insert into bakery.inventory_cost_balances as b(workspace,item_id,quantity,value_cents,updated_at)
    values(p_workspace,p_item,item.quantity,p_value,clock_timestamp())
    on conflict(workspace,item_id) do update set quantity=excluded.quantity,value_cents=excluded.value_cents,updated_at=excluded.updated_at;
  return true;
end;
$$;

create function bakery.track_inventory_cost()
returns trigger language plpgsql set search_path = '' as $$
declare
  previous bakery.inventory_cost_balances;
  old_quantity numeric := new.balance_after-new.quantity_delta;
  old_value numeric;
  next_value numeric;
  deduction numeric;
begin
  if not exists(select 1 from bakery.inventory_cost_policies p where p.workspace=new.workspace and p.approved_at<=new.at)
    then return new; end if;
  select * into previous from bakery.inventory_cost_balances
    where workspace=new.workspace and item_id=new.item_id for update;
  old_value:=case when old_quantity=0 then 0 when old_quantity=previous.quantity then previous.value_cents end;
  if new.quantity_delta=0 then
    next_value:=old_value;
  elsif new.kind='receive' then
    next_value:=old_value+new.cost_cents;
  elsif new.quantity_delta<0 and old_quantity>0 then
    deduction:=-new.quantity_delta*old_value/old_quantity;
    next_value:=old_value-deduction;
  end if;
  if new.balance_after=0 then next_value:=0; end if;
  if new.kind in ('bake','pack','waste','expired','return') then
    insert into bakery.inventory_cost_events(workspace,id,item_id,movement_id,kind,amount_cents,units,batch_id,actor,occurred_at)
      values(new.workspace,new.id,new.item_id,new.id,new.kind,deduction,abs(new.quantity_delta),new.batch_id,new.actor,new.at);
  end if;
  insert into bakery.inventory_cost_balances as b(workspace,item_id,quantity,value_cents,updated_at)
    values(new.workspace,new.item_id,new.balance_after,next_value,new.at)
    on conflict(workspace,item_id) do update set quantity=excluded.quantity,value_cents=excluded.value_cents,updated_at=excluded.updated_at;
  return new;
end;
$$;
create trigger track_inventory_costs after insert on bakery.inventory_movements
  for each row execute function bakery.track_inventory_cost();

create function public.bakery_finance_cost_summary(p_workspace uuid,p_from date,p_until date)
returns jsonb language sql stable set search_path = '' as $$
  with costs as (
    select * from bakery.inventory_cost_events c where c.workspace=p_workspace and
      (c.occurred_at at time zone 'America/New_York')::date between p_from and p_until
  ), unmatched as (
    select count(*)::int as rows from bakery.inventory_movements m where m.workspace=p_workspace and m.kind in ('bake','pack','waste')
      and (m.at at time zone 'America/New_York')::date between p_from and p_until
      and not exists(select 1 from costs c where c.movement_id=m.id)
  )
  select jsonb_build_object(
    'method',(select method from bakery.inventory_cost_policies where workspace=p_workspace),
    'ingredientUse',round(sum(amount_cents) filter(where kind='bake')),
    'packagingUse',round(sum(amount_cents) filter(where kind='pack')),
    'waste',round(sum(amount_cents) filter(where kind in ('waste','expired'))),
    'unknownMovements',count(*) filter(where kind in ('bake','pack','waste','expired') and amount_cents is null)+(select rows from unmatched),
    'openingValuesNeeded',coalesce((
      select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'quantity',i.quantity,'unit',i.base_unit,'revision',i.revision) order by i.name)
      from bakery.inventory_items i left join bakery.inventory_cost_balances b on b.workspace=i.workspace and b.item_id=i.id
      where i.workspace=p_workspace and i.active and i.quantity>0 and b.value_cents is null
    ),'[]'::jsonb)
  ) from costs;
$$;

revoke all on function public.bakery_approve_cost_policy(uuid,uuid),public.bakery_open_inventory_cost(uuid,uuid,uuid,uuid,int,bigint,text),
  public.bakery_finance_cost_summary(uuid,date,date),bakery.track_inventory_cost() from public,anon,authenticated;
grant execute on function public.bakery_approve_cost_policy(uuid,uuid),public.bakery_open_inventory_cost(uuid,uuid,uuid,uuid,int,bigint,text),
  public.bakery_finance_cost_summary(uuid,date,date),bakery.track_inventory_cost() to service_role;
