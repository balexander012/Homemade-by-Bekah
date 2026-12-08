create index inventory_bake_movements_by_batch on bakery.inventory_movements(workspace,batch_id) where kind='bake';
create index production_batch_cost_period on bakery.production_batches(workspace,(coalesce(finished_at,usage_recorded_at)))
  where usage_recorded_at is not null or status='complete';

create function bakery.batch_material_amounts(p_batch bakery.production_batches)
returns table(ingredient_cents numeric,known_cents numeric,unpriced bigint,untracked integer)
language sql stable set search_path = '' as $$
  with movements as (
    select sum(c.amount_cents) as known,
      count(*) filter(where c.amount_cents is null) as missing
    from bakery.inventory_movements m left join bakery.inventory_cost_events c on c.workspace=m.workspace and c.movement_id=m.id
    where m.workspace=p_batch.workspace and m.batch_id=p_batch.id and m.kind='bake'
      and m.id=md5(p_batch.id::text || '/' || m.item_id::text)::uuid
  ), coverage as (
    select count(*) as allocations from bakery.inventory_allocations a join bakery.inventory_items i
      on i.workspace=a.workspace and i.id=a.item_id and i.kind='ingredient'
    where a.workspace=p_batch.workspace and a.requirement=p_batch.id
  ), exceptions as (
    select case when jsonb_typeof(p_batch.input->'unknownSupplies')='array'
      then jsonb_array_length(p_batch.input->'unknownSupplies') else 0 end as unknown
  )
  select case when p_batch.usage_recorded_at is not null and movements.missing=0 and exceptions.unknown=0 and coverage.allocations>0
      then coalesce(movements.known,0) end,
    movements.known,movements.missing,exceptions.unknown
  from movements,coverage,exceptions;
$$;

create function bakery.batch_material_snapshot(p_batch bakery.production_batches)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'ingredientCents',round(cost.ingredient_cents),
    'knownIngredientCents',round(cost.known_cents),
    'perUsableUnitCents',case when p_batch.status='complete' and p_batch.actual_yield>p_batch.yield_waste
      then round(cost.ingredient_cents/(p_batch.actual_yield-p_batch.yield_waste),4) end,
    'unpricedMovements',cost.unpriced,'untrackedSupplies',cost.untracked,
    'usableUnits',case when p_batch.status='complete' then p_batch.actual_yield-p_batch.yield_waste end
  ) from bakery.batch_material_amounts(p_batch) cost;
$$;

create function bakery.order_material_snapshot(p_order bakery.orders)
returns jsonb language sql stable set search_path = '' as $$
  with lines as (
    select l.line,l.line->>'id' as id,l.line->>'label' as label,
      (l.line->>'quantity')::int-coalesce((p_order.cancelled_lines->>(l.line->>'id'))::int,0) as quantity,
      case when jsonb_typeof(l.line->'mapping'->'parts')='array' then
        bakery.order_recipe_mapping_matches(p_order,l.line,l.line->'mapping') and jsonb_array_length(l.line->'mapping'->'parts')>0
        else false end as mapped
    from jsonb_array_elements(p_order.items) l(line)
  ), expected as (
    select l.id as line_id,(p->>'versionId')::uuid as version_id,sum((p->>'units')::int*l.quantity) as units
    from lines l cross join lateral jsonb_array_elements(case when l.mapped then l.line->'mapping'->'parts' else '[]'::jsonb end) p
    where l.quantity>0 group by l.id,(p->>'versionId')::uuid
  ), actual as (
    select r.line_id,r.version_id,
      coalesce(sum(b.actual_yield-b.yield_waste) filter(where b.status='complete'),0) as usable,
      count(*) filter(where b.status<>'complete') as unfinished,
      count(*) filter(where cost.ingredient_cents is null) as incomplete_costs,
      sum(cost.ingredient_cents) as actual_cents,sum(cost.known_cents) as known_cents
    from bakery.production_requirements r
    join bakery.production_batches b on b.workspace=r.workspace and b.requirement=r.id and b.status<>'canceled'
    cross join lateral bakery.batch_material_amounts(b) cost
    where r.workspace=p_order.workspace and r.order_id=p_order.id
    group by r.line_id,r.version_id
  ), checked as (
    select coalesce(e.line_id,a.line_id) as line_id,
      e.units is not null and a.usable=e.units and a.unfinished=0 and a.incomplete_costs=0 as covered,
      e.units is not null and a.usable=e.units and a.unfinished=0 as yield_matches,
      a.actual_cents,a.known_cents
    from expected e full join actual a using(line_id,version_id)
  ), ingredient as (
    select count(*)>0 and coalesce(bool_and(covered is true),false) and
      not exists(select 1 from lines where quantity>0 and mapped is not true) as covered,
      count(*)>0 and not exists(select 1 from lines where quantity>0 and mapped is not true) as mapped,
      count(*)>0 and coalesce(bool_and(yield_matches is true),false) as yield_matches,
      sum(checked.actual_cents) as actual_cents,sum(checked.known_cents) as known_cents
    from checked
  ), packing as (
    select packed.cost_cents as known_cents,packed.order_id is not null as recorded,
      packed.basis=bakery.order_packaging_lines(p_order) and packed.cost_cents is not null as covered
    from (select 1) seed left join bakery.order_packing packed on packed.workspace=p_order.workspace and packed.order_id=p_order.id
  ), eligible as (
    select p_order.cancelled_at is null and p_order.refund=p_order.refund_reviewed
        and exists(select 1 from lines where quantity>0) as confirmed
  )
  select jsonb_build_object(
    'ingredientsCents',case when eligible.confirmed and ingredient.covered then round(ingredient.actual_cents) end,
    'knownIngredientCents',round(ingredient.known_cents),
    'packagingCents',case when eligible.confirmed and packing.covered then packing.known_cents end,
    'knownPackagingCents',packing.known_cents,
    'materialsCents',case when eligible.confirmed and ingredient.covered and packing.covered
      then round(ingredient.actual_cents)+packing.known_cents end,
    'issues',to_jsonb(array_remove(array[
      case when not eligible.confirmed then 'Review fulfillment and refunded quantities' end,
      case when not ingredient.mapped then 'Confirm recipe allocations' end,
      case when ingredient.mapped and not ingredient.yield_matches then 'Match finished yield to quantities required' end,
      case when ingredient.yield_matches and not ingredient.covered then 'Some ingredient costs are unavailable' end,
      case when not packing.recorded then 'Packaging usage is pending' end,
      case when packing.recorded and not packing.covered then 'Review packaging changes or missing costs' end
    ],null)),
    'lines',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'label',l.label,'units',l.quantity,
      'ingredientsCents',case when eligible.confirmed and l.mapped and details.covered then round(details.actual_cents) end)
      order by l.id) from lines l
      cross join lateral (select count(*)>0 and coalesce(bool_and(c.covered is true),false) as covered,
        sum(c.actual_cents) as actual_cents from checked c where c.line_id=l.id) details
      where l.quantity>0),'[]'::jsonb)
  ) from ingredient,packing,eligible where not p_order.test;
$$;

create function public.bakery_costed_production_snapshot(p_workspace uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r.requirement || jsonb_build_object('batches',coalesce((
    select jsonb_agg(b.row || case when b.row->>'status'='complete' or b.row->>'usage_recorded_at' is not null
      then jsonb_build_object('material_cost',bakery.batch_material_snapshot(batch)) else '{}'::jsonb end order by b.seq)
    from jsonb_array_elements(r.requirement->'batches') with ordinality b(row,seq)
    join bakery.production_batches batch on batch.workspace=p_workspace and batch.id=(b.row->>'id')::uuid
  ),'[]'::jsonb)) order by r.seq),'[]'::jsonb)
  from jsonb_array_elements(public.bakery_production_snapshot(p_workspace)) with ordinality r(requirement,seq);
$$;

create function public.bakery_finance_materials(p_workspace uuid,p_from date,p_until date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with bounds as (
    select p_from::timestamp at time zone 'America/New_York' as start_at,
      (p_until+1)::timestamp at time zone 'America/New_York' as end_at
  ), batch_period as (
    select b.*,coalesce(b.finished_at,b.usage_recorded_at) as at,v.document->>'name' as name
    from bakery.production_batches b join bakery.production_requirements r on r.workspace=b.workspace and r.id=b.requirement
    join public.recipe_versions v on v.id=r.version_id and v.workspace_id=r.workspace
    cross join bounds
    where b.workspace=p_workspace and (b.usage_recorded_at is not null or b.status='complete')
      and coalesce(b.finished_at,b.usage_recorded_at)>=bounds.start_at and coalesce(b.finished_at,b.usage_recorded_at)<bounds.end_at
    order by at desc,b.id limit 251
  ), order_period as (
    select o as order_record,o.id,o.pickup_at,o.buyer from bakery.orders o cross join bounds
    where o.workspace=p_workspace and not o.test and o.pickup_at>=bounds.start_at and o.pickup_at<bounds.end_at
      and (o.status in ('paid','refunded') or o.manual_confirmed_at is not null and o.status='held'
        or exists(select 1 from bakery.order_packing p where p.workspace=o.workspace and p.order_id=o.id)
        or exists(select 1 from bakery.production_requirements r join bakery.production_batches b
          on b.workspace=r.workspace and b.requirement=r.id
          where r.workspace=o.workspace and r.order_id=o.id and (b.usage_recorded_at is not null or b.status='complete')))
    order by o.pickup_at desc,o.id limit 251
  )
  select jsonb_build_object('batchesTruncated',(select count(*)>250 from batch_period),
    'ordersTruncated',(select count(*)>250 from order_period),
    'batches',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'at',p.at,'name',p.name,'status',p.status,
      'cost',bakery.batch_material_snapshot(b)) order by p.at desc,p.id)
      from (select * from batch_period order by at desc,id limit 250) p
      join bakery.production_batches b on b.workspace=p.workspace and b.id=p.id),'[]'::jsonb),
    'orders',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'pickupAt',p.pickup_at,'buyer',p.buyer,
      'cost',bakery.order_material_snapshot(p.order_record)) order by p.pickup_at desc,p.id)
      from (select * from order_period order by pickup_at desc,id limit 250) p),'[]'::jsonb)
  );
$$;

create function public.bakery_finance_order_materials(p_workspace uuid,p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select bakery.order_material_snapshot(o) from bakery.orders o where o.workspace=p_workspace and o.id=p_id and not o.test;
$$;

revoke all on function bakery.batch_material_amounts(bakery.production_batches),bakery.batch_material_snapshot(bakery.production_batches),
  bakery.order_material_snapshot(bakery.orders),public.bakery_costed_production_snapshot(uuid),
  public.bakery_finance_materials(uuid,date,date),public.bakery_finance_order_materials(uuid,uuid) from public,anon,authenticated;
grant execute on function public.bakery_costed_production_snapshot(uuid),public.bakery_finance_materials(uuid,date,date),
  public.bakery_finance_order_materials(uuid,uuid) to service_role;
