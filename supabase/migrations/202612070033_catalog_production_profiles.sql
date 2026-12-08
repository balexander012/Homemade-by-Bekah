create table bakery.catalog_production_profiles (
  workspace uuid not null,
  catalog_id text not null,
  catalog_revision integer not null,
  revision integer not null default 0,
  mapping jsonb not null,
  primary key(workspace,catalog_id),
  foreign key(workspace,catalog_id) references bakery.checkout_catalog(workspace,id)
);
alter table bakery.catalog_production_profiles enable row level security;
revoke all on bakery.catalog_production_profiles from public,anon,authenticated;
grant select,insert,update on bakery.catalog_production_profiles to service_role;

create function bakery.production_flavor(p_name text)
returns text language sql immutable set search_path = '' as $$
  select lower(regexp_replace(btrim(normalize(p_name)), '[[:space:]]+', ' ', 'g'));
$$;

create function bakery.current_production_recipe(p_workspace uuid,p_version uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists(
    select 1 from public.recipe_approvals a join public.recipe_versions v
      on v.workspace_id=a.workspace_id and v.id=a.version_id
    where a.workspace_id=p_workspace and a.version_id=p_version and bakery.tested_exact_recipe(v.document)
  );
$$;

create function bakery.catalog_line_production(p_workspace uuid,p_item jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  catalog bakery.checkout_catalog;
  profile bakery.catalog_production_profiles;
  selection jsonb := p_item->'selection';
  allocated jsonb;
  choice_count integer;
  selected_count integer;
  selected_units integer;
  parts jsonb;
begin
  if jsonb_typeof(selection->'allocation') is distinct from 'array'
    or selection->'modifiers' is distinct from '[]'::jsonb then return null; end if;
  allocated:=selection->'allocation';

  select * into catalog from bakery.checkout_catalog c
    where c.workspace=p_workspace and c.active and c.square_variation_id=p_item->>'variationId'
      and not exists (
        select 1 from bakery.checkout_catalog duplicate where duplicate.workspace=c.workspace and duplicate.active
          and duplicate.square_variation_id=c.square_variation_id and duplicate.id<>c.id
      );
  if not found then return null; end if;
  select * into profile from bakery.catalog_production_profiles
    where workspace=p_workspace and catalog_id=catalog.id and catalog_revision=catalog.revision;
  if not found then return null; end if;

  if catalog.selection_size=0 then
    if allocated<>'[]'::jsonb then return null; end if;
    parts:=profile.mapping->'parts';
  else
    if exists (
      select 1 from jsonb_array_elements(allocated) choice
      where not coalesce(jsonb_typeof(choice->0)='string' and jsonb_typeof(choice->1)='number'
        and choice->>1 ~ '^([1-9][0-9]?|100)$', false)
    ) then return null; end if;
    select count(*)::int,count(distinct choice->>0)::int,coalesce(sum((choice->>1)::int),0)::int
      into choice_count,selected_count,selected_units from jsonb_array_elements(allocated) choice;
    if selected_units<>catalog.selection_size or selected_count<>choice_count then return null; end if;

    select jsonb_agg(jsonb_set(part,'{units}',to_jsonb((part->>'units')::int*(choice->>1)::int)) order by choice->>0)
      into parts
      from jsonb_array_elements(allocated) choice
      join lateral jsonb_array_elements(profile.mapping->'parts') part on part->>'flavor'=choice->>0;
    if coalesce(jsonb_array_length(parts),0)<>choice_count
      or exists (select 1 from jsonb_array_elements(parts) part where (part->>'units')::int>10000)
      then return null; end if;
  end if;
  if exists (select 1 from jsonb_array_elements(parts) part
    where not bakery.current_production_recipe(p_workspace,(part->>'versionId')::uuid))
    then return null; end if;
  return jsonb_build_object('parts',parts,'packaging',profile.mapping->'packaging');
end;
$$;

create or replace function bakery.apply_square_recipe_mappings(p_workspace uuid,p_order uuid)
returns void language plpgsql set search_path = '' as $$
declare
  pending bakery.orders;
  mapped_items jsonb;
begin
  select * into pending from bakery.orders
    where workspace=p_workspace and id=p_order and not test and status='paid'
      and picked_up_at is null and cancelled_at is null for update;
  if not found then return; end if;

  select jsonb_agg(case when chosen.mapping is null then line
    else jsonb_set(line,'{mapping}',chosen.mapping || '{"productionApproved":true}'::jsonb) end order by pos)
    into mapped_items
    from jsonb_array_elements(pending.items) with ordinality l(line,pos)
    left join bakery.square_order_details d on d.workspace=p_workspace and d.order_id=p_order
      and d.environment='production' and d.order_version=pending.square_order_version
    left join lateral (
      select (jsonb_agg(item)->0) as item from jsonb_array_elements(d.details->'lines') item
      where item->>'id'=line->>'id' and coalesce(line->'mapping','null'::jsonb)='null'::jsonb
      having count(*)=1
    ) verified on true
    left join lateral (
      select m.mapping from bakery.square_recipe_mappings m
        where m.workspace=p_workspace and m.variation_id=verified.item->>'variationId'
          and m.selection_signature=verified.item->'selection'->>'signature'
          and bakery.order_recipe_mapping_matches(pending,line,m.mapping)
          and not exists (select 1 from jsonb_array_elements(m.mapping->'parts') part
            where not bakery.current_production_recipe(p_workspace,(part->>'versionId')::uuid))
    ) exact on true
    left join lateral (
      select fallback.mapping from (select bakery.catalog_line_production(p_workspace,verified.item) as mapping) fallback
      where exact.mapping is null and bakery.order_recipe_mapping_matches(pending,line,fallback.mapping)
    ) catalog on true
    cross join lateral (select coalesce(exact.mapping,catalog.mapping) as mapping) chosen;

  if mapped_items is not null and mapped_items is distinct from pending.items then
    update bakery.orders set items=mapped_items where workspace=p_workspace and id=p_order;
  end if;
end;
$$;

create function public.bakery_catalog_production_profiles(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(p)-'workspace' order by p.catalog_id),'[]'::jsonb)
  from bakery.catalog_production_profiles p where p.workspace=p_workspace;
$$;

create function public.bakery_save_catalog_production(p_workspace uuid,p_actor uuid,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  catalog bakery.checkout_catalog;
  previous bakery.catalog_production_profiles;
  profile jsonb := p_data->'mapping';
  expected_revision integer := (p_data->>'revision')::integer;
  parts jsonb := profile->'parts';
  packages jsonb := profile->'packaging';
  upcoming_order uuid;
begin
  if not exists(select 1 from public.workspace_members
    where workspace_id=p_workspace and user_id=p_actor and role='admin') then
    raise exception 'A workspace admin must set production recipes' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text || '/catalog',0));
  select * into catalog from bakery.checkout_catalog where workspace=p_workspace and id=p_data->>'id';
  if not found or catalog.revision is distinct from (p_data->>'catalogRevision')::int then
    raise exception 'Reload the product before saving production settings' using errcode='40001';
  end if;
  if catalog.active and exists (
    select 1 from bakery.checkout_catalog duplicate where duplicate.workspace=p_workspace and duplicate.active
      and duplicate.square_variation_id=catalog.square_variation_id and duplicate.id<>catalog.id
  ) then raise exception 'Use each active Square variation for only one catalog product' using errcode='23514'; end if;
  select * into previous from bakery.catalog_production_profiles where workspace=p_workspace and catalog_id=catalog.id;
  if coalesce(previous.revision,-1) is distinct from expected_revision then
    raise exception 'Reload the production profile before saving' using errcode='40001';
  end if;
  if jsonb_typeof(parts) is distinct from 'array' or not bakery.valid_packaging(packages) then
    raise exception 'Choose production recipes and confirm packaging per item' using errcode='23514';
  end if;
  if jsonb_array_length(parts) not between 1 and 20 or exists (
    select 1 from jsonb_array_elements(parts) part where not coalesce(
      jsonb_typeof(part->'units')='number' and part->>'units' ~ '^([1-9][0-9]{0,3}|10000)$'
      and part->>'versionId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',false)
  ) then raise exception 'Enter whole production units and a recipe for each mapped item' using errcode='23514'; end if;
  if exists (select 1 from jsonb_array_elements(parts) part
    where not bakery.current_production_recipe(p_workspace,(part->>'versionId')::uuid))
    then raise exception 'Choose an approved tested recipe with an exact yield' using errcode='23514'; end if;

  if catalog.selection_size=0 then
    if exists (select 1 from jsonb_array_elements(parts) part where part ? 'flavor') or (
      select count(distinct part->>'versionId') from jsonb_array_elements(parts) part
    )<>jsonb_array_length(parts) then
      raise exception 'A standard product needs each recipe once, without flavor choices' using errcode='23514';
    end if;
  elsif exists (
    select 1 from jsonb_array_elements(parts) part
    where not exists (select 1 from jsonb_each_text(catalog.flavors) f
      where bakery.production_flavor(f.value)=part->>'flavor')
  ) or (select count(distinct part->>'flavor') from jsonb_array_elements(parts) part)<>jsonb_array_length(parts) then
    raise exception 'Choose one recipe per configured flavor' using errcode='23514';
  end if;

  if catalog.id in ('traditional-cookie-box-6','traditional-cookie-box-12','mini-cookie-jars') and
    (packages->0->>'quantity'<>'1' or packages->0->>'unit'<>'each') then
    raise exception 'Confirm one box or jar per purchased item' using errcode='23514';
  end if;
  if catalog.id in ('traditional-cookie-box-6','traditional-cookie-box-12') and exists (
    select 1 from jsonb_array_elements(parts) part where part->>'units'<>'1'
  ) then raise exception 'A selected box flavor counts as one cookie' using errcode='23514'; end if;

  insert into bakery.catalog_production_profiles as p(workspace,catalog_id,catalog_revision,mapping)
    values(p_workspace,catalog.id,catalog.revision,profile)
    on conflict(workspace,catalog_id) do update set catalog_revision=excluded.catalog_revision,
      mapping=excluded.mapping,revision=p.revision+1;
  insert into bakery.audit(workspace,actor,action,reference,previous_recipe_mapping)
    values(p_workspace,p_actor,'save_catalog_production',catalog.id,previous.mapping);

  -- Include paid orders already imported while preserving their existing recipe snapshots.
  for upcoming_order in
    select o.id from bakery.orders o join bakery.square_order_details d
      on d.workspace=o.workspace and d.order_id=o.id and d.order_version=o.square_order_version
    where o.workspace=p_workspace and not o.test and o.status='paid'
      and o.picked_up_at is null and o.cancelled_at is null and o.pickup_at>=now() and d.environment='production'
      and exists (select 1 from jsonb_array_elements(d.details->'lines') item
        join lateral jsonb_array_elements(o.items) line on line->>'id'=item->>'id'
        where item->>'variationId'=catalog.square_variation_id
          and coalesce(line->'mapping','null'::jsonb)='null'::jsonb)
    order by o.id
  loop
    perform bakery.apply_square_recipe_mappings(p_workspace,upcoming_order);
  end loop;
end;
$$;

revoke all on function bakery.production_flavor(text),bakery.current_production_recipe(uuid,uuid),
  bakery.catalog_line_production(uuid,jsonb),public.bakery_catalog_production_profiles(uuid),
  public.bakery_save_catalog_production(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function bakery.production_flavor(text),bakery.current_production_recipe(uuid,uuid),
  bakery.catalog_line_production(uuid,jsonb),public.bakery_catalog_production_profiles(uuid),
  public.bakery_save_catalog_production(uuid,uuid,jsonb) to service_role;
