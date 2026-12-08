-- Packaging belongs to the order, including orders whose flavors bake separately.
alter table bakery.orders add constraint orders_workspace_unique unique(workspace,id);

create table bakery.order_packing (
  workspace uuid not null,
  order_id uuid not null,
  id uuid not null default gen_random_uuid(),
  basis jsonb not null,
  plan_token text not null,
  supplies jsonb not null,
  usage jsonb not null,
  recorded_by uuid not null references auth.users,
  packed_at timestamptz not null default clock_timestamp(),
  cost_cents bigint,
  primary key(workspace,order_id),
  unique(workspace,id),
  foreign key(workspace,order_id) references bakery.orders(workspace,id)
);

alter table bakery.order_packing enable row level security;
revoke all on bakery.order_packing from public,anon,authenticated;

create function bakery.valid_packaging(p_supplies jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_supplies)='array' then jsonb_array_length(p_supplies) between 1 and 10 and not exists(
    select 1 from jsonb_array_elements(p_supplies) s
    where not coalesce(jsonb_typeof(s)='object' and jsonb_typeof(s->'name')='string'
      and length(btrim(s->>'name')) between 1 and 100 and jsonb_typeof(s->'unit')='string'
      and length(btrim(s->>'unit')) between 1 and 30
      and jsonb_typeof(s->'quantity')='number' and s->>'quantity' ~ '^([1-9][0-9]{0,3}|10000)$',false)
  ) else false end;
$$;

create function bakery.order_packaging_lines(p_order bakery.orders)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',line->>'id','label',line->>'label','quantity',quantity,
    'packaging',case when bakery.order_recipe_mapping_matches(p_order,line,line->'mapping')
      and bakery.valid_packaging(line->'mapping'->'packaging') then line->'mapping'->'packaging' else '[]'::jsonb end)
    order by line->>'id'),'[]'::jsonb)
  from jsonb_array_elements(p_order.items) line
  cross join lateral (select (line->>'quantity')::int-coalesce((p_order.cancelled_lines->>(line->>'id'))::int,0) as quantity) q
  where q.quantity>0;
$$;

create function bakery.order_packing_status(p_order bakery.orders)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  basis jsonb;
  previous bakery.order_packing;
  supplies jsonb;
  issues jsonb;
  token text;
begin
  if p_order.test then return null; end if;
  basis:=bakery.order_packaging_lines(p_order);
  select * into previous from bakery.order_packing where workspace=p_order.workspace and order_id=p_order.id;
  if found then
    return jsonb_build_object('state',case when previous.basis=basis and p_order.refund_reviewed=p_order.refund
        and p_order.cancelled_at is null then 'packed' else 'review' end,
      'packedAt',previous.packed_at,'costCents',previous.cost_cents,'supplies',previous.supplies);
  end if;
  if p_order.picked_up_at is not null or p_order.cancelled_at is not null or jsonb_array_length(basis)=0
    or not (p_order.status in ('paid','refunded') or p_order.status='held' and p_order.manual_confirmed_at is not null)
    then return null; end if;

  with source as (
    select line->>'label' as label,pkg->>'name' as name,pkg->>'unit' as unit,
      (pkg->>'quantity')::numeric * (line->>'quantity')::int as needed
    from jsonb_array_elements(basis) line cross join lateral jsonb_array_elements(line->'packaging') pkg
  ), matched as (
    select s.*,i.id,i.name as item_name,i.base_unit,i.quantity,c.base_per_unit
    from source s
    left join bakery.inventory_conversions c on c.workspace=p_order.workspace
      and c.name=lower(btrim(s.name)) and c.unit=lower(btrim(s.unit))
    left join bakery.inventory_items i on i.workspace=c.workspace and i.id=c.item_id and i.active and i.kind='packaging'
  ), totals as (
    select id,item_name,base_unit,round(sum(needed*base_per_unit),6) as expected
    from matched where id is not null
    group by id,item_name,base_unit
  ), problems as (
    select 'Choose packaging for ' || (line->>'label') as issue from jsonb_array_elements(basis) line
      where line->'packaging'='[]'::jsonb
    union select 'Link ' || name || ' (' || unit || ') to a packaging item in Inventory' from matched where id is null
    union select 'Count ' || item_name || ' in Inventory' from matched where id is not null and quantity is null
    union select 'Verify the unit conversion for ' || item_name from totals where expected<=0 or expected>100000000
    union select 'Review refunded quantities before recording packaging' where p_order.refund_reviewed<>p_order.refund
  )
  select coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',item_name,'unit',base_unit,'expected',expected) order by id)
    from totals),'[]'::jsonb),coalesce((select jsonb_agg(issue order by issue) from problems),'[]'::jsonb)
    into supplies,issues;
  token:=md5(jsonb_build_array(basis,supplies)::text);
  return jsonb_build_object('state',case when issues='[]'::jsonb and supplies<>'[]'::jsonb then 'ready' else 'missing' end,
    'token',token,'supplies',supplies,'issues',issues);
end;
$$;

create function public.bakery_packing_dashboard(p_workspace uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with original as (select public.bakery_snapshot(p_workspace) as data)
  select jsonb_set(original.data,'{orders}',coalesce((
    select jsonb_agg(row || jsonb_build_object('packing',bakery.order_packing_status(o)) order by seq)
    from jsonb_array_elements(original.data->'orders') with ordinality l(row,seq)
    join bakery.orders o on o.workspace=p_workspace and o.id=(row->>'id')::uuid
  ),'[]'::jsonb)) from original;
$$;

create function public.bakery_packing_order_details(p_workspace uuid,p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select detail || jsonb_build_object('packing',bakery.order_packing_status(o))
  from bakery.orders o cross join lateral public.bakery_order_details(p_workspace,p_id) detail
  where o.workspace=p_workspace and o.id=p_id and detail is not null;
$$;

create function public.bakery_set_line_packaging(p_workspace uuid,p_actor uuid,p_order uuid,p_line text,p_expected jsonb,p_supplies jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  current_order bakery.orders;
  line jsonb;
  revised jsonb;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into current_order from bakery.orders where workspace=p_workspace and id=p_order and not test
    and picked_up_at is null and cancelled_at is null and
    (status in ('paid','refunded') or status='held' and manual_confirmed_at is not null) for update;
  if not found or exists(select 1 from bakery.order_packing where workspace=p_workspace and order_id=p_order)
    then raise exception 'Refresh the open order before changing packaging' using errcode='40001'; end if;
  select item into line from jsonb_array_elements(current_order.items) item where item->>'id'=p_line;
  if jsonb_typeof(line->'mapping') is distinct from 'object'
    or coalesce(line->'mapping'->'packaging','[]'::jsonb) is distinct from p_expected
    then raise exception 'Refresh the recipe mapping before changing packaging' using errcode='40001'; end if;
  revised:=jsonb_set(line->'mapping','{packaging}',p_supplies);
  if not bakery.valid_packaging(p_supplies) or not bakery.order_recipe_mapping_matches(current_order,line,revised)
    then raise exception 'Check the packaging quantities and keep one primary container per unit' using errcode='23514'; end if;
  if revised=line->'mapping' then return; end if;
  update bakery.orders set items=(select jsonb_agg(case when item->>'id'=p_line then jsonb_set(item,'{mapping}',revised)
    else item end order by seq) from jsonb_array_elements(current_order.items) with ordinality l(item,seq))
    where workspace=p_workspace and id=p_order;
  insert into bakery.audit(workspace,actor,action,reference,previous_recipe_mapping)
    values(p_workspace,p_actor,'edit_line_packaging',p_order::text || '/' || p_line,line->'mapping');
end;
$$;

create function public.bakery_record_order_packing(p_workspace uuid,p_actor uuid,p_order uuid,p_token text,p_usage jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  current_order bakery.orders;
  previous bakery.order_packing;
  plan jsonb;
  packing_id uuid:=gen_random_uuid();
  item record;
  cost bigint;
  handled int:=0;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into current_order from bakery.orders where workspace=p_workspace and id=p_order and not test for update;
  if not found then raise exception 'Order is unavailable for packing' using errcode='23514'; end if;
  select * into previous from bakery.order_packing where workspace=p_workspace and order_id=p_order;
  if found then
    if previous.plan_token=p_token and previous.usage=p_usage then return; end if;
    raise exception 'Packaging is already recorded. Review the saved order before changing inventory' using errcode='40001';
  end if;
  plan:=bakery.order_packing_status(current_order);
  if plan->>'state' is distinct from 'ready' or plan->>'token' is distinct from p_token then
    raise exception 'Refresh the packing list and review its supplies before recording usage' using errcode='40001'; end if;
  if jsonb_typeof(p_usage) is distinct from 'object' or (select count(*) from jsonb_object_keys(p_usage))<>jsonb_array_length(plan->'supplies')
    then raise exception 'Confirm each packaging quantity' using errcode='23514'; end if;
  for item in
    select i.id,i.revision,p_usage->i.id::text as used from jsonb_array_elements(plan->'supplies') s
    join bakery.inventory_items i on i.workspace=p_workspace and i.id=(s->>'id')::uuid and i.active and i.kind='packaging'
    order by i.id for update of i
  loop
    handled:=handled+1;
    if jsonb_typeof(item.used) is distinct from 'number' or (item.used::text)::numeric not between 0 and 100000000
      or (item.used::text)::numeric<>round((item.used::text)::numeric,6)
      then raise exception 'Enter a valid quantity for each packaging supply' using errcode='23514'; end if;
    if (item.used::text)::numeric>0 then
      perform public.bakery_move_inventory(p_workspace,p_actor,item.id,
        md5('packing/' || packing_id::text || '/' || item.id::text)::uuid,item.revision,
        jsonb_build_object('kind','pack','quantity',item.used,'batchId',packing_id));
    end if;
  end loop;
  if handled<>jsonb_array_length(plan->'supplies') then
    raise exception 'Refresh the packing list after the inventory change' using errcode='40001'; end if;
  select case when count(m.id)=count(c.amount_cents) then coalesce(round(sum(c.amount_cents)),0) end into cost
    from bakery.inventory_movements m left join bakery.inventory_cost_events c on c.workspace=m.workspace and c.movement_id=m.id
    where m.workspace=p_workspace and m.batch_id=packing_id and m.kind='pack';
  insert into bakery.order_packing(workspace,order_id,id,basis,plan_token,supplies,usage,recorded_by,cost_cents)
    values(p_workspace,p_order,packing_id,bakery.order_packaging_lines(current_order),p_token,(
      select jsonb_agg(supply || jsonb_build_object('used',p_usage->(supply->>'id')) order by supply->>'id')
      from jsonb_array_elements(plan->'supplies') supply
    ),p_usage,p_actor,cost);
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'record_order_packing',p_order::text);
end;
$$;

revoke all on function bakery.valid_packaging(jsonb),bakery.order_packaging_lines(bakery.orders),
  bakery.order_packing_status(bakery.orders),public.bakery_packing_dashboard(uuid),public.bakery_packing_order_details(uuid,uuid),
  public.bakery_set_line_packaging(uuid,uuid,uuid,text,jsonb,jsonb),public.bakery_record_order_packing(uuid,uuid,uuid,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.bakery_packing_dashboard(uuid),public.bakery_packing_order_details(uuid,uuid),public.bakery_set_line_packaging(uuid,uuid,uuid,text,jsonb,jsonb),
  public.bakery_record_order_packing(uuid,uuid,uuid,text,jsonb) to service_role;
