-- Extend the existing stock ledger with the receipt as entered.
alter table bakery.inventory_items add column cost_aliases text[] not null default '{}',
  add column grams_per_ml numeric(18,8) check (grams_per_ml > 0);

create table bakery.notebook_purchases (
  workspace uuid not null references public.workspaces,
  id uuid not null,
  item_id uuid not null,
  purchased_on date not null,
  pack_quantity numeric not null check (pack_quantity > 0),
  pack_unit text not null check (length(pack_unit) between 1 and 40),
  base_quantity numeric(18,6) not null check (base_quantity > 0),
  total_cents bigint not null check (total_cents between 0 and 100000000),
  store text,
  source text not null check (source in ('chatgpt','app','shopping_list','import')),
  raw_text text,
  actor uuid not null references auth.users,
  created_at timestamptz not null default clock_timestamp(),
  primary key (workspace,id),
  foreign key (workspace,item_id) references bakery.inventory_items(workspace,id),
  foreign key (workspace,id) references bakery.inventory_movements(workspace,id)
);
create index notebook_purchases_by_item on bakery.notebook_purchases(workspace,item_id,purchased_on desc,created_at desc);
alter table bakery.notebook_purchases enable row level security;
revoke all on bakery.notebook_purchases from public,anon,authenticated;
grant select,insert on bakery.notebook_purchases to service_role;

-- Maintain the existing historical consumption events. A count preserves the
-- average; an explicitly priced receipt can establish the first known average.
create or replace function bakery.track_inventory_cost()
returns trigger language plpgsql set search_path = '' as $$
declare
  previous bakery.inventory_cost_balances;
  old_quantity numeric := new.balance_after-new.quantity_delta;
  old_value numeric;
  unit_value numeric;
  next_value numeric;
  deduction numeric;
begin
  if not exists(select 1 from bakery.inventory_cost_policies p where p.workspace=new.workspace and p.approved_at<=new.at)
    then return new; end if;
  select * into previous from bakery.inventory_cost_balances
    where workspace=new.workspace and item_id=new.item_id for update;
  old_value:=case when old_quantity=0 then 0 when old_quantity=previous.quantity then previous.value_cents end;
  unit_value:=old_value/nullif(old_quantity,0);
  if new.quantity_delta=0 then
    next_value:=old_value;
  elsif new.kind='receive' then
    next_value:=case when old_value is null and new.input->>'notebook'='true'
      then new.cost_cents/nullif(new.quantity_delta,0)*new.balance_after else old_value+new.cost_cents end;
  elsif new.quantity_delta<0 and old_quantity>0 then
    deduction:=-new.quantity_delta*unit_value;
    next_value:=old_value-deduction;
  elsif new.kind='count' then
    next_value:=unit_value*new.balance_after;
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

create function public.bakery_log_notebook_purchase(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  item bakery.inventory_items;
  shopping bakery.shopping_items;
  purchased bakery.notebook_purchases;
  item_id uuid := (p_data->>'itemId')::uuid;
  shopping_id uuid := (p_data->>'shoppingId')::uuid;
  cents bigint := (p_data->>'cents')::bigint;
  qty numeric(18,6) := (p_data->>'baseQuantity')::numeric;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  -- Match the existing shopping-to-inventory lock order.
  if shopping_id is not null then
    select * into shopping from bakery.shopping_items where workspace=p_workspace and id=shopping_id for update;
  end if;
  select * into item from bakery.inventory_items i where i.workspace=p_workspace and i.id=item_id and i.active for update;
  if not found then raise exception 'Inventory item is unavailable' using errcode='23514'; end if;
  select * into purchased from bakery.notebook_purchases where workspace=p_workspace and id=p_id;
  if found then
    if purchased.actor<>p_actor or purchased.item_id<>item.id or purchased.total_cents<>cents or purchased.base_quantity<>qty
      then raise exception 'This purchase reference has already been used' using errcode='23505'; end if;
    return;
  end if;
  if item.revision is distinct from (p_data->>'revision')::int
    then raise exception 'Stock changed. Preview the purchase again.' using errcode='40001'; end if;
  if item.quantity is null then raise exception 'Count the stock before receiving this purchase' using errcode='23514'; end if;
  if shopping_id is not null and (shopping.id is null or shopping.item_id is distinct from item.id or shopping.state not in ('planned','purchased'))
    then raise exception 'This shopping item is already closed or does not match the purchase' using errcode='23514'; end if;
  perform public.bakery_approve_cost_policy(p_workspace,p_actor);
  perform public.bakery_move_inventory(p_workspace,p_actor,item.id,p_id,item.revision,
    jsonb_build_object('kind','receive','quantity',qty,'costCents',cents,'notebook',true,'supplier',p_data->>'store'));
  insert into bakery.notebook_purchases(workspace,id,item_id,purchased_on,pack_quantity,pack_unit,base_quantity,total_cents,store,source,raw_text,actor)
    values(p_workspace,p_id,item.id,(p_data->>'day')::date,(p_data->>'quantity')::numeric,p_data->>'unit',qty,cents,
      p_data->>'store',p_data->>'source',p_data->>'rawText',p_actor);
  insert into public.baking_audit(workspace_id,actor,oauth_client,relation_name,row_id,action)
    values(p_workspace,p_actor,p_data->>'oauthClient','notebook_purchases',p_id,'INSERT');
  if shopping_id is not null then
    update bakery.shopping_items set state='received',received_quantity=qty,cost_cents=cents,revision=revision+1,updated_at=clock_timestamp()
      where workspace=p_workspace and id=shopping_id;
  end if;
end;
$$;

create function public.bakery_notebook_cost_inputs(p_workspace uuid,p_actor uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with receipts as (
    select m.id,m.item_id,m.quantity_delta as base_quantity,m.cost_cents as total_cents,coalesce(p.purchased_on,
      (m.at at time zone 'America/New_York')::date) as purchased_on,m.at,
      coalesce(p.pack_quantity,m.quantity_delta) as pack_quantity,coalesce(p.pack_unit,i.base_unit) as pack_unit,
      coalesce(p.store,m.supplier) as store
    from bakery.inventory_movements m join bakery.inventory_items i on (i.workspace,i.id)=(m.workspace,m.item_id)
    left join bakery.notebook_purchases p on (p.workspace,p.id)=(m.workspace,m.id)
    where m.workspace=p_workspace and m.kind='receive' and m.quantity_delta>0
  ), current_menu as (
    select distinct on(v.id) v.id,v.label,v.price,v.mapping
    from bakery.variants v join bakery.windows w on w.id=v.window_id
    where w.workspace=p_workspace and w.state<>'draft'
    order by v.id,(w.state='open') desc,w.opens_at desc
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',i.id,'name',i.name,'kind',i.kind,'unit',i.base_unit,'revision',i.revision,'aliases',i.cost_aliases,'density',i.grams_per_ml::text,
      'quantity',i.quantity::text,'average',case when i.quantity=b.quantity and b.quantity>0 then (b.value_cents/b.quantity/100)::text end,
      'latest',(last.total_cents/last.base_quantity/100)::text,'latestDate',last.purchased_on) order by i.name,i.id)
      from bakery.inventory_items i left join bakery.inventory_cost_balances b on (b.workspace,b.item_id)=(i.workspace,i.id)
      left join lateral (select r.* from receipts r where r.item_id=i.id and r.total_cents is not null order by r.purchased_on desc,r.at desc,r.id limit 1) last on true
      where i.workspace=p_workspace and i.active),'[]'),
    'conversions',coalesce((select jsonb_agg(jsonb_build_object('item',item_id,'name',name,'unit',unit,'factor',base_per_unit::text))
      from bakery.inventory_conversions where workspace=p_workspace),'[]'),
    'purchases',coalesce((select jsonb_agg(to_jsonb(r) order by r.purchased_on desc,r.at desc,r.id)
      from (select * from receipts order by purchased_on desc,at desc,id limit 80) r),'[]'),
    'products',coalesce((select jsonb_agg(jsonb_build_object('id',coalesce(c.id,v.id),'name',coalesce(c.label,v.label),
      'price',v.price,'mapping',coalesce(p.mapping,v.mapping)) order by coalesce(c.label,v.label))
      from current_menu v full join (select * from bakery.checkout_catalog where workspace=p_workspace) c on c.id=v.id
      left join bakery.catalog_production_profiles p on p.workspace=c.workspace and p.catalog_id=c.id and p.catalog_revision=c.revision
      where c.active is true or c.id is null),'[]')
  ) where exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor);
$$;

create table bakery.notebook_order_cost_snapshots (
  workspace uuid not null,
  order_id uuid not null,
  snapshot jsonb not null,
  captured_at timestamptz not null default clock_timestamp(),
  primary key (workspace,order_id),
  foreign key (workspace,order_id) references bakery.orders(workspace,id)
);
alter table bakery.notebook_order_cost_snapshots enable row level security;
revoke all on bakery.notebook_order_cost_snapshots from public,anon,authenticated;
grant select on bakery.notebook_order_cost_snapshots to service_role;

create function bakery.freeze_notebook_order_cost()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.picked_up_at is not null and old.picked_up_at is null and not new.test then
    insert into bakery.notebook_order_cost_snapshots(workspace,order_id,snapshot)
      values(new.workspace,new.id,bakery.order_material_snapshot(new)) on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger freeze_notebook_order_cost after update of picked_up_at on bakery.orders
for each row execute function bakery.freeze_notebook_order_cost();

create function public.bakery_notebook_paid_orders(p_workspace uuid,p_actor uuid,p_from date,p_until date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with paid as (
    select o.*, f.fee_cents, f.refunded_cents, f.charged_cents, m.payment_method,
      (coalesce(o.pickup_at,f.charged_at,m.received_at,o.payment_updated_at) at time zone 'America/New_York')::date as report_day,
      d.details->'lines' as provider_lines,
      m.primary_input->'items' as manual_lines,
      coalesce(s.snapshot,bakery.order_material_snapshot(o)) as materials,
      f.payment_id is not null or m.received_at is not null as payment_verified
    from bakery.orders o left join bakery.square_financial_sales f on f.workspace=o.workspace and f.order_id=o.id
    left join bakery.manual_orders m on m.workspace=o.workspace and m.order_id=o.id
    left join bakery.square_order_details d on d.workspace=o.workspace and d.order_id=o.id
    left join bakery.notebook_order_cost_snapshots s on s.workspace=o.workspace and s.order_id=o.id
    where o.workspace=p_workspace and not o.test and o.status in ('paid','refunded')
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'day',report_day,'buyer',buyer,'total',total,'refund',refund,
    'feeCents',fee_cents,'paymentVerified',payment_verified,'paymentMethod',payment_method,'collected',charged_cents,
    'providerLines',provider_lines,'manualLines',manual_lines,'lines',items,'materials',materials) order by report_day,id),'[]')
  from paid where report_day between p_from and p_until
    and exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor);
$$;

revoke all on function public.bakery_log_notebook_purchase(uuid,uuid,uuid,jsonb),
  public.bakery_notebook_cost_inputs(uuid,uuid), public.bakery_notebook_paid_orders(uuid,uuid,date,date),
  bakery.freeze_notebook_order_cost() from public,anon,authenticated;
grant execute on function public.bakery_log_notebook_purchase(uuid,uuid,uuid,jsonb),
  public.bakery_notebook_cost_inputs(uuid,uuid), public.bakery_notebook_paid_orders(uuid,uuid,date,date) to service_role;
