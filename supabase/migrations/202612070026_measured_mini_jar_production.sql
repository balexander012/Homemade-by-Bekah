-- Snapshot the selected mini-jar flavor and validate each jar's confirmed packing quantity.
create function bakery.mini_jar_flavor(p_order bakery.orders,p_line jsonb)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_order.input ? 'selections' and p_line->>'variantId'='mini-cookie-jars'
      then coalesce(p_line->>'miniJarFlavor',case when starts_with(p_line->>'providerNote','Flavor: ')
        then lower(regexp_replace(btrim(substr(p_line->>'providerNote',9)), '[[:space:]]+', ' ', 'g')) end,'')
    when p_order.input ? 'squareOrderId' and p_line->>'label' ~* '^(16 oz )?Mini Cookie Jars?( · |$)'
      then coalesce(p_line->>'miniJarFlavor','')
  end;
$$;

create function bakery.order_recipe_mapping_matches(p_order bakery.orders,p_line jsonb,p_mapping jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select case when jar.flavor is null
    then bakery.cookie_box_mapping_matches(bakery.cookie_box_allocation(p_order,p_line),p_mapping)
    else coalesce(jar.flavor<>'' and jsonb_typeof(p_mapping->'parts')='array'
      and jsonb_array_length(p_mapping->'parts')=1
      and p_mapping->'parts'->0->>'flavor'=jar.flavor
      and p_mapping->'parts'->0->>'units' ~ '^([1-9][0-9]{0,3}|10000)$'
      and p_mapping->'packaging'->0->>'quantity'='1'
      and p_mapping->'packaging'->0->>'unit'='each',false)
  end from (select bakery.mini_jar_flavor(p_order,p_line) as flavor) jar;
$$;

create or replace function bakery.tested_exact_recipe(p_document jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_document->>'status'='Tested' and jsonb_typeof(p_document->'yieldLow')='number'
    and (p_document->>'yieldLow')::numeric>0 and case
      when jsonb_typeof(p_document->'doughYield')='object' then
        case when jsonb_typeof(p_document->'doughYield'->'batchGrams')='number'
              and jsonb_typeof(p_document->'doughYield'->'portionGrams')='number'
          then (p_document->'doughYield'->>'portionGrams')::numeric>0
            and (p_document->'doughYield'->>'batchGrams')::numeric between
              (p_document->'doughYield'->>'portionGrams')::numeric and 100000
          else false end
      else p_document->'doughYield' is null and (p_document->'yieldHigh' is null or p_document->'yieldHigh'=p_document->'yieldLow')
    end,false);
$$;

revoke all on function bakery.mini_jar_flavor(bakery.orders,jsonb),
  bakery.order_recipe_mapping_matches(bakery.orders,jsonb,jsonb) from public,anon,authenticated;
grant execute on function bakery.mini_jar_flavor(bakery.orders,jsonb),
  bakery.order_recipe_mapping_matches(bakery.orders,jsonb,jsonb) to service_role;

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
    select jsonb_agg(line
      || case when coalesce(line->'cookieAllocation','{}'::jsonb)='{}'::jsonb
        and jsonb_typeof(incoming->'cookieAllocation')='object' and incoming->'cookieAllocation'<>'{}'::jsonb
        then jsonb_build_object('cookieAllocation',incoming->'cookieAllocation') else '{}'::jsonb end
      || case when coalesce(line->>'miniJarFlavor','')='' and coalesce(incoming->>'miniJarFlavor','')<>''
        then jsonb_build_object('miniJarFlavor',incoming->'miniJarFlavor') else '{}'::jsonb end order by ord)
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
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into current_order from bakery.orders
    where workspace=p_workspace and id=p_order and not test and (status in ('paid','refunded') or status='held' and manual_confirmed_at is not null)
      and picked_up_at is null and cancelled_at is null for update;
  if found then
    select line into current_line from jsonb_array_elements(current_order.items) line where line->>'id'=p_line;
  end if;
  if current_line is null or (current_line->'mapping'<>'null'::jsonb
      and bakery.order_recipe_mapping_matches(current_order,current_line,current_line->'mapping'))
    then raise exception 'Refresh orders before mapping this item' using errcode='40001'; end if;
  if not bakery.order_recipe_mapping_matches(current_order,current_line,p_mapping) then
    if bakery.mini_jar_flavor(current_order,current_line) is not null then
      raise exception 'Confirm the ordered flavor, cookie count and one jar per item' using errcode='23514';
    end if;
    raise exception 'Match every ordered cookie flavor and include one box per item' using errcode='23514';
  end if;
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

create or replace function public.bakery_snapshot(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'orders',coalesce((select jsonb_agg((to_jsonb(o)-'input'-'email') || jsonb_build_object('items',
      (select jsonb_agg(line || jsonb_build_object('cookieAllocation',bakery.cookie_box_allocation(o,line),'miniJarFlavor',bakery.mini_jar_flavor(o,line)) order by ordinal)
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
      and bakery.order_recipe_mapping_matches(p_order,line,line->'mapping')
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
           and bakery.order_recipe_mapping_matches(o,line,match.mapping)
           then jsonb_set(line,'{mapping}',match.mapping || '{"productionApproved":true}'::jsonb) else line end order by ord)
    from jsonb_array_elements(o.items) with ordinality l(line,ord) left join match on match.line_id=line->>'id'
  )
  where o.workspace=p_workspace and o.id=p_order and not o.test
    and o.status='paid' and o.picked_up_at is null and o.cancelled_at is null
    and exists (select 1 from match join lateral jsonb_array_elements(o.items) line
      on line->>'id'=match.line_id and line->'mapping'='null'::jsonb
      and bakery.order_recipe_mapping_matches(o,line,match.mapping));
$$;

create or replace function public.bakery_production_recipe(p_workspace uuid,p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select v.document from bakery.production_requirements r
  join public.recipe_versions v on v.workspace_id=r.workspace and v.id=r.version_id
  join bakery.orders o on o.workspace=r.workspace and o.id=r.order_id
  cross join lateral jsonb_array_elements(o.items) line
  where r.workspace=p_workspace and r.id=p_id and line->>'id'=r.line_id
    and bakery.order_recipe_mapping_matches(o,line,line->'mapping')
    and bakery.tested_exact_recipe(v.document)
    and exists(select 1 from jsonb_array_elements(line->'mapping'->'parts') part where part->>'versionId'=r.version_id::text)
    and (line->'mapping'->>'productionApproved'='true' or exists(
      select 1 from public.recipe_approvals a where a.workspace_id=r.workspace and a.version_id=v.id
    ));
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
  flavor_label text;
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
    flavor_label:=null;
    for choice in select key,value from jsonb_each_text(selection.data->'flavors') order by key loop
      if not (catalog.flavors ? choice.key) or choice.value::int not between 1 and catalog.selection_size
        then raise exception 'Choose a valid flavor allocation' using errcode='23514'; end if;
      option_count:=option_count+choice.value::int;
      flavor_label:=catalog.flavors->>choice.key;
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
      'miniJarFlavor',case when catalog.id='mini-cookie-jars' and option_count=1
        then lower(regexp_replace(btrim(flavor_label), '[[:space:]]+', ' ', 'g')) end,
      'unitPriceCents',priced.price,'mapping',case when option_count=0 then priced.mapping else null end
    ));
  end loop;
  update bakery.orders set items=slots where workspace=p_workspace and id=p_id;
  return result || jsonb_build_object('quotedItems',slots);
end;
$$;

-- Recheck outstanding demand. Existing completed batches and measured ingredient use stay recorded.
do $refresh_active_demand$
declare upcoming bakery.orders;
begin
  for upcoming in select o.* from bakery.orders o
    where not o.test and o.picked_up_at is null and o.cancelled_at is null
      and (o.status in ('paid','refunded') or (o.status='held' and o.manual_confirmed_at is not null))
      and exists(select 1 from jsonb_array_elements(o.items) line where bakery.mini_jar_flavor(o,line) is not null)
      and exists(select 1 from bakery.production_requirements r where r.workspace=o.workspace and r.order_id=o.id)
  loop
    perform bakery.refresh_production_requirements(upcoming);
  end loop;
end;
$refresh_active_demand$;
