create table bakery.square_recipe_mappings (
  workspace uuid not null references public.workspaces,
  variation_id text not null check (variation_id ~ '^[a-zA-Z0-9_-]{1,100}$'),
  selection_signature text not null check (selection_signature ~ '^[a-f0-9]{64}$'),
  mapping jsonb not null check (jsonb_typeof(mapping)='object'),
  approved_by uuid not null,
  approved_at timestamptz not null default clock_timestamp(),
  primary key (workspace,variation_id,selection_signature)
);
alter table bakery.square_recipe_mappings enable row level security;
revoke all on bakery.square_recipe_mappings from public,anon,authenticated;
grant select,insert on bakery.square_recipe_mappings to service_role;

create function bakery.apply_square_recipe_mappings(p_workspace uuid,p_order uuid)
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
        where not exists (select 1 from public.recipe_approvals a
          where a.workspace_id=p_workspace and a.version_id=(part->>'versionId')::uuid)
      )
  )
  update bakery.orders o set items=(
    select jsonb_agg(case when line->'mapping'='null'::jsonb and match.mapping is not null
           then jsonb_set(line,'{mapping}',match.mapping) else line end order by ord)
    from jsonb_array_elements(o.items) with ordinality l(line,ord) left join match on match.line_id=line->>'id'
  )
  where o.workspace=p_workspace and o.id=p_order and not o.test
    and o.status='paid' and o.picked_up_at is null and o.cancelled_at is null
    and exists (select 1 from match join lateral jsonb_array_elements(o.items) line
      on line->>'id'=match.line_id and line->'mapping'='null'::jsonb);
$$;

create function bakery.square_recipe_imported()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.environment='production' and exists(
    select 1 from bakery.orders o where o.id=new.order_id and o.workspace=new.workspace
      and o.square_order_version=new.order_version
  ) then
    perform bakery.apply_square_recipe_mappings(new.workspace,new.order_id);
  end if;
  return new;
end;
$$;

create trigger apply_stored_square_recipe after insert or update on bakery.square_order_details
  for each row execute function bakery.square_recipe_imported();

create function public.bakery_map_pickup_line_reusable(
  p_workspace uuid,p_actor uuid,p_order uuid,p_line text,p_mapping jsonb
)
returns void language plpgsql set search_path = '' as $$
declare
  selection text;
  variation text;
begin
  perform public.bakery_map_pickup_line(p_workspace,p_actor,p_order,p_line,p_mapping);
  select item->>'variationId',item->'selection'->>'signature' into variation,selection
    from bakery.square_order_details d join bakery.orders o on o.id=d.order_id and o.workspace=d.workspace
    cross join lateral jsonb_array_elements(d.details->'lines') item
    where d.workspace=p_workspace and d.order_id=p_order and d.environment='production'
      and d.order_version=o.square_order_version and item->>'id'=p_line;
  if variation is null or selection is null then
    raise exception 'Square has not verified an exact reusable product selection' using errcode='23514';
  end if;
  insert into bakery.square_recipe_mappings(workspace,variation_id,selection_signature,mapping,approved_by)
    values(p_workspace,variation,selection,p_mapping,p_actor) on conflict do nothing;
  if not exists(select 1 from bakery.square_recipe_mappings m where
    m.workspace=p_workspace and m.variation_id=variation and m.selection_signature=selection and m.mapping=p_mapping)
    then raise exception 'This product selection already has a different reusable mapping' using errcode='23514'; end if;
  insert into bakery.audit(workspace,actor,action,reference)
    values(p_workspace,p_actor,'approve_square_recipe_mapping',variation || '/' || selection);
end;
$$;

revoke all on function bakery.apply_square_recipe_mappings(uuid,uuid),bakery.square_recipe_imported(),
  public.bakery_map_pickup_line_reusable(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function bakery.apply_square_recipe_mappings(uuid,uuid),bakery.square_recipe_imported(),
  public.bakery_map_pickup_line_reusable(uuid,uuid,uuid,text,jsonb) to service_role;
