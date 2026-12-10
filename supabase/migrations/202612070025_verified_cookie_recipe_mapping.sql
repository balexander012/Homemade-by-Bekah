-- Preserve verified cookie counts independently of mutable storefront labels and recipes.
alter table bakery.audit add column previous_recipe_mapping jsonb;

create function bakery.cookie_box_allocation(p_order bakery.orders,p_line jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case
    when p_order.input ? 'selections' and jsonb_typeof(p_line->'flavors')='object'
      and (select sum(value::int) from jsonb_each_text(p_line->'flavors'))>1 then p_line->'flavors'
    when p_order.input ? 'squareOrderId' and p_line->>'label' ~ '^Traditional Cookie Box [(][0-9]+[)]( · |$)'
      then coalesce(nullif(p_line->'cookieAllocation','null'::jsonb),'{}'::jsonb)
  end;
$$;

create function bakery.cookie_box_mapping_matches(p_alloc jsonb,p_mapping jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select p_alloc is null or coalesce(
    p_alloc<>'{}'::jsonb and jsonb_typeof(p_mapping->'parts')='array'
    and p_mapping->'packaging'->0->>'quantity'='1'
    and p_mapping->'packaging'->0->>'unit'='each'
    and jsonb_array_length(p_mapping->'parts')=(select count(*) from jsonb_each(p_alloc))
    and (select jsonb_object_agg(row->>'flavor',row->'units')
      from jsonb_array_elements(p_mapping->'parts') row where coalesce(row->>'flavor','')<>'')=p_alloc,false);
$$;

create function bakery.tested_exact_recipe(p_document jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_document->>'status'='Tested' and jsonb_typeof(p_document->'yieldLow')='number'
    and (p_document->>'yieldLow')::numeric>0
    and (p_document->'yieldHigh' is null or p_document->'yieldHigh'=p_document->'yieldLow'),false);
$$;

-- The foreground import can restore the counts on existing purchases with the same line snapshot.
create or replace function public.bakery_import_square_pickup(p_workspace uuid,p_id uuid,p_data jsonb,p_payment jsonb,p_event text default null)
returns text language plpgsql set search_path = '' as $$
declare
  imported text;
  current_order bakery.orders;
  enriched jsonb;
begin
  perform bakery.lock_booking_capacity(p_workspace);
  insert into bakery.orders(id,workspace,buyer,email,pickup_at,items,total,test,status,input)
    values (p_id,p_workspace,p_data->>'buyer',p_data->>'email',(p_data->>'pickup')::timestamptz,
      p_data->'items',(p_data->>'amount')::int,(p_data->>'test')::boolean,'paying',p_data)
    on conflict (id) do nothing;
  select * into current_order from bakery.orders where id=p_id and workspace=p_workspace and window_id is null
    and input->>'squareOrderId'=p_data->>'squareOrderId' and test=(p_data->>'test')::boolean for update;
  if not found then raise exception 'Square order conflicts with an existing checkout' using errcode='23505'; end if;
  imported:=public.bakery_apply_payment(p_workspace,p_id,p_payment,p_event);
  if imported in ('applied','replayed') and current_order.picked_up_at is null and current_order.cancelled_at is null
    and (select jsonb_object_agg(row->>'id',jsonb_build_array(row->'label',row->'quantity')) from jsonb_array_elements(current_order.items) row)
      =(select jsonb_object_agg(row->>'id',jsonb_build_array(row->'label',row->'quantity')) from jsonb_array_elements(p_data->'items') row) then
    select jsonb_agg(case when coalesce(line->'cookieAllocation','{}'::jsonb)='{}'::jsonb
      and jsonb_typeof(incoming->'cookieAllocation')='object' and incoming->'cookieAllocation'<>'{}'::jsonb
      then jsonb_set(line,'{cookieAllocation}',incoming->'cookieAllocation') else line end order by ord)
      into enriched from jsonb_array_elements(current_order.items) with ordinality as l(line,ord)
      join lateral jsonb_array_elements(p_data->'items') incoming on incoming->>'id'=line->>'id';
    if enriched is distinct from current_order.items then
      update bakery.orders set items=enriched where workspace=p_workspace and id=p_id;
    end if;
  end if;
  return imported;
end;
$$;

create or replace function public.bakery_map_pickup_line(p_workspace uuid,p_actor uuid,p_order uuid,p_line text,p_mapping jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  current_order bakery.orders;
  current_line jsonb;
  allocation jsonb;
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into current_order from bakery.orders
    where workspace=p_workspace and id=p_order and not test and (status in ('paid','refunded') or status='held' and manual_confirmed_at is not null)
      and picked_up_at is null and cancelled_at is null for update;
  if found then
    select line into current_line from jsonb_array_elements(current_order.items) line where line->>'id'=p_line;
  end if;
  allocation:=bakery.cookie_box_allocation(current_order,current_line);
  if current_line is null or (current_line->'mapping'<>'null'::jsonb
      and bakery.cookie_box_mapping_matches(allocation,current_line->'mapping'))
    then raise exception 'Refresh orders before mapping this item' using errcode='40001'; end if;
  if not bakery.cookie_box_mapping_matches(allocation,p_mapping)
    then raise exception 'Match every ordered cookie flavor and include one box per item' using errcode='23514'; end if;
  if jsonb_array_length(p_mapping->'parts')<1 or exists (
    select 1 from jsonb_array_elements(p_mapping->'parts') part where not exists(
      select 1 from public.recipe_approvals a join public.recipe_versions v on v.workspace_id=a.workspace_id and v.id=a.version_id
      where a.workspace_id=p_workspace and a.version_id=(part->>'versionId')::uuid and bakery.tested_exact_recipe(v.document)))
    then raise exception 'Choose an approved tested recipe with an exact yield' using errcode='23514'; end if;
  update bakery.orders set items=(
    select jsonb_agg(case when line->>'id'=p_line
      then jsonb_set(line,'{mapping}',p_mapping || '{"productionApproved":true}'::jsonb) else line end order by ord)
    from jsonb_array_elements(current_order.items) with ordinality as lines(line,ord)
  ) where workspace=p_workspace and id=p_order;
  insert into bakery.audit(workspace,actor,action,reference,previous_recipe_mapping)
    values(p_workspace,p_actor,'map_pickup_line',p_order::text || '/' || p_line,nullif(current_line->'mapping','null'::jsonb));
end;
$$;

revoke all on function bakery.cookie_box_allocation(bakery.orders,jsonb),
  bakery.cookie_box_mapping_matches(jsonb,jsonb),bakery.tested_exact_recipe(jsonb) from public,anon,authenticated;
grant execute on function bakery.cookie_box_allocation(bakery.orders,jsonb),
  bakery.cookie_box_mapping_matches(jsonb,jsonb),bakery.tested_exact_recipe(jsonb) to service_role;

create or replace function public.bakery_snapshot(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'orders',coalesce((select jsonb_agg((to_jsonb(o)-'input'-'email') || jsonb_build_object('items',
      (select jsonb_agg(line || jsonb_build_object('cookieAllocation',bakery.cookie_box_allocation(o,line)) order by ordinal)
       from jsonb_array_elements(o.items) with ordinality as items(line,ordinal))) order by o.pickup_at,o.id)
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
      and bakery.cookie_box_mapping_matches(bakery.cookie_box_allocation(p_order,line),line->'mapping')
      and exists(select 1 from public.recipe_versions v
        where v.workspace_id=p_order.workspace and v.id=(part->>'versionId')::uuid
          and bakery.tested_exact_recipe(v.document)
          and (line->'mapping'->>'productionApproved'='true' or exists(
            select 1 from public.recipe_approvals a where a.workspace_id=v.workspace_id and a.version_id=v.id)))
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

create or replace function bakery.apply_square_recipe_mappings(p_workspace uuid,p_order uuid)
returns void language sql set search_path = '' as $$
  with match as (
    select item->>'id' as line_id,m.mapping
    from bakery.square_order_details d
    cross join lateral jsonb_array_elements(d.details->'lines') item
    join bakery.square_recipe_mappings m on m.workspace=d.workspace and m.variation_id=item->>'variationId'
      and m.selection_signature=item->'selection'->>'signature'
    where d.workspace=p_workspace and d.order_id=p_order and d.environment='production'
      and not exists (
        select 1 from jsonb_array_elements(m.mapping->'parts') part
        where not exists (select 1 from public.recipe_approvals a join public.recipe_versions v
          on v.workspace_id=a.workspace_id and v.id=a.version_id
          where a.workspace_id=p_workspace and a.version_id=(part->>'versionId')::uuid
            and bakery.tested_exact_recipe(v.document))
      )
  )
  update bakery.orders o set items=(
    select jsonb_agg(case when line->'mapping'='null'::jsonb and match.mapping is not null
           and bakery.cookie_box_mapping_matches(bakery.cookie_box_allocation(o,line),match.mapping)
           then jsonb_set(line,'{mapping}',match.mapping || '{"productionApproved":true}'::jsonb) else line end order by ord)
    from jsonb_array_elements(o.items) with ordinality l(line,ord) left join match on match.line_id=line->>'id'
  )
  where o.workspace=p_workspace and o.id=p_order and not o.test
    and o.status='paid' and o.picked_up_at is null and o.cancelled_at is null
    and exists (select 1 from match join lateral jsonb_array_elements(o.items) line
      on line->>'id'=match.line_id and line->'mapping'='null'::jsonb
      and bakery.cookie_box_mapping_matches(bakery.cookie_box_allocation(o,line),match.mapping));
$$;

create or replace function public.bakery_production_recipe(p_workspace uuid,p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select v.document from bakery.production_requirements r
  join public.recipe_versions v on v.workspace_id=r.workspace and v.id=r.version_id
  join bakery.orders o on o.workspace=r.workspace and o.id=r.order_id
  cross join lateral jsonb_array_elements(o.items) line
  where r.workspace=p_workspace and r.id=p_id and line->>'id'=r.line_id
    and bakery.cookie_box_mapping_matches(bakery.cookie_box_allocation(o,line),line->'mapping')
    and bakery.tested_exact_recipe(v.document)
    and exists(select 1 from jsonb_array_elements(line->'mapping'->'parts') part where part->>'versionId'=r.version_id::text)
    and (line->'mapping'->>'productionApproved'='true' or exists(
      select 1 from public.recipe_approvals a where a.workspace_id=r.workspace and a.version_id=v.id
    ));
$$;

create or replace function public.bakery_plan_batch(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  demand bakery.production_requirements;
  existing bakery.production_batches;
  target_units int := (p_data->>'target')::int;
  scheduled date := (p_data->>'day')::date;
  committed int;
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into demand from bakery.production_requirements
    where workspace=p_workspace and id=(p_data->>'requirement')::uuid for update;
  if not found then raise exception 'Production requirement is unavailable' using errcode='23514'; end if;
  select * into existing from bakery.production_batches where workspace=p_workspace and id=p_id;
  if found then
    if existing.requirement<>demand.id or existing.input<>p_data then
      raise exception 'This production batch reference is already in use' using errcode='23505';
    end if;
    return;
  end if;
  select coalesce(sum(case when b.status='complete' then b.actual_yield-b.yield_waste else b.target end),0) into committed
    from bakery.production_batches b where b.workspace=p_workspace and b.requirement=demand.id and b.status<>'canceled';
  if demand.needs_review or demand.revision<>(p_data->>'revision')::int
    or target_units is null or target_units not between 1 and 100000 or target_units>demand.units_required-committed
    or scheduled is null or scheduled>(demand.pickup_at at time zone 'America/New_York')::date
    then raise exception 'Review the current pickup date and remaining production quantity' using errcode='40001'; end if;
  if public.bakery_production_recipe(p_workspace,demand.id) is null
    then raise exception 'Approve a tested recipe before planning a batch' using errcode='23514'; end if;
  insert into bakery.production_batches(workspace,id,requirement,actor,target,scheduled_on,status,input)
    values(p_workspace,p_id,demand.id,p_actor,target_units,scheduled,'planned',p_data);
  insert into bakery.inventory_allocations(workspace,item_id,requirement,needed_on,reserved)
    select p_workspace,(row->>'item')::uuid,p_id,scheduled,(row->>'quantity')::numeric
    from jsonb_array_elements(coalesce(p_data->'supplies','[]')) row;
end;
$$;

create or replace function public.bakery_change_batch(p_workspace uuid,p_actor uuid,p_id uuid,p_revision int,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  batch bakery.production_batches;
  demand bakery.production_requirements;
  action text := p_data->>'action';
  produced int := (p_data->>'actual')::int;
  waste int := (p_data->>'waste')::int;
  scheduled date := (p_data->>'day')::date;
  ingredient record;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select r.* into demand from bakery.production_requirements r
    join bakery.production_batches b on b.workspace=r.workspace and b.requirement=r.id
    where b.workspace=p_workspace and b.id=p_id for update of r;
  if not found then raise exception 'Production batch is unavailable' using errcode='23514'; end if;
  select * into batch from bakery.production_batches where workspace=p_workspace and id=p_id for update;
  if action='record_usage' and batch.usage_recorded_at is not null then return; end if;
  if batch.revision<>p_revision then raise exception 'Refresh the production batch before saving' using errcode='40001'; end if;
  if action='move' and batch.status='planned' and scheduled<=(demand.pickup_at at time zone 'America/New_York')::date then
    update bakery.production_batches set scheduled_on=scheduled,scheduled_locked=true,revision=revision+1
      where workspace=p_workspace and id=p_id;
    update bakery.inventory_allocations set needed_on=scheduled
      where workspace=p_workspace and requirement=p_id and released_at is null;
  elsif action='start' and batch.status='planned' and not demand.needs_review
    and public.bakery_production_recipe(p_workspace,demand.id) is not null then
    update bakery.production_batches set status='active',started_at=clock_timestamp(),revision=revision+1
      where workspace=p_workspace and id=p_id;
  elsif action='record_usage' and batch.status='active' and batch.usage_recorded_at is null then
    if jsonb_typeof(p_data->'usage') is distinct from 'object' or exists(
      select 1 from bakery.inventory_allocations a where a.workspace=p_workspace and a.requirement=p_id
        and not (p_data->'usage' ? a.item_id::text)
    ) then raise exception 'Confirm the usage of every reserved ingredient' using errcode='23514'; end if;
    for ingredient in
      select a.item_id,i.revision,i.kind,(p_data->'usage'->>a.item_id::text)::numeric as used
      from bakery.inventory_allocations a join bakery.inventory_items i on i.workspace=a.workspace and i.id=a.item_id
      where a.workspace=p_workspace and a.requirement=p_id and a.released_at is null order by a.item_id for update of i
    loop
      if ingredient.used is null or ingredient.used<0 then
        raise exception 'Confirm a valid physical quantity' using errcode='23514';
      end if;
      if ingredient.used>0 then
        perform public.bakery_move_inventory(p_workspace,p_actor,ingredient.item_id,
          md5(p_id::text || '/' || ingredient.item_id::text)::uuid,ingredient.revision,
          jsonb_build_object('kind',case when ingredient.kind='ingredient' then 'bake' else 'pack' end,
            'quantity',ingredient.used,'batchId',p_id));
      end if;
    end loop;
    update bakery.production_batches set usage_recorded_at=clock_timestamp(),revision=revision+1
      where workspace=p_workspace and id=p_id;
  elsif action='complete' and batch.status='active' and produced between 0 and 100000 and waste between 0 and produced
    and (batch.usage_recorded_at is not null or not exists(select 1 from bakery.inventory_allocations a
      where a.workspace=p_workspace and a.requirement=p_id)) then
    update bakery.production_batches set status='complete',actual_yield=produced,yield_waste=waste,
      finished_at=clock_timestamp(),revision=revision+1 where workspace=p_workspace and id=p_id;
    update bakery.inventory_allocations set released_at=clock_timestamp()
      where workspace=p_workspace and requirement=p_id and released_at is null;
  elsif action='cancel' and batch.status='planned' then
    update bakery.production_batches set status='canceled',revision=revision+1 where workspace=p_workspace and id=p_id;
    update bakery.inventory_allocations set released_at=clock_timestamp()
      where workspace=p_workspace and requirement=p_id and released_at is null;
    if not exists(select 1 from bakery.production_batches b
      where b.workspace=p_workspace and b.requirement=demand.id and b.status in ('planned','active')) then
      update bakery.production_requirements set needs_review=false,revision=revision+1
        where workspace=p_workspace and id=demand.id and needs_review;
    end if;
  else
    raise exception 'This production batch cannot make that change' using errcode='23514';
  end if;
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'production_' || action,p_id::text);
end;
$$;

-- Recheck outstanding demand. Existing completed batches and measured ingredient use stay recorded.
do $refresh_active_demand$
declare upcoming bakery.orders;
begin
  for upcoming in select o.* from bakery.orders o
    where not o.test and o.picked_up_at is null and o.cancelled_at is null
      and (o.status in ('paid','refunded') or (o.status='held' and o.manual_confirmed_at is not null))
      and exists(select 1 from bakery.production_requirements r where r.workspace=o.workspace and r.order_id=o.id)
  loop
    perform bakery.refresh_production_requirements(upcoming);
  end loop;
end;
$refresh_active_demand$;
