-- New component links must reference a tested, preferred version from the same kitchen.
-- A component already pinned in the kitchen stays available for edits and duplication.
create function bakery.check_recipe_component_versions()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  linked jsonb;
  reference uuid;
begin
  if jsonb_typeof(new.document->'ingredients') is distinct from 'array' then return new; end if;
  for linked in select ingredient from jsonb_array_elements(new.document->'ingredients') ingredient
      where ingredient ? 'subrecipeVersionId' loop
    reference:=nullif(linked->>'subrecipeVersionId','')::uuid;
    if reference is null or not exists(
      select 1 from public.recipe_versions v where v.workspace_id=new.workspace_id and v.id=reference
      and v.document->>'status'='Tested'
      and (exists(select 1 from public.recipe_approvals a where a.workspace_id=v.workspace_id and a.version_id=v.id)
        or exists(select 1 from public.recipe_versions prior where prior.workspace_id=new.workspace_id
          and prior.document->'ingredients' @> jsonb_build_array(jsonb_build_object('subrecipeVersionId',reference))))
    ) then
      raise exception 'Choose a tested preferred component recipe from this kitchen' using errcode='23514';
    end if;
  end loop;
  return new;
end;
$$;

create trigger check_recipe_component_versions before insert on public.recipe_versions
  for each row execute function bakery.check_recipe_component_versions();

create function public.bakery_production_recipe_bundle(p_workspace uuid,p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with recursive eligible(document) as (
    select public.bakery_production_recipe(p_workspace,p_id)
  ), linked(id,document) as (
    select null::uuid,document from eligible where document is not null
    union
    select v.id,v.document from linked
      cross join lateral jsonb_array_elements(case when jsonb_typeof(linked.document->'ingredients')='array'
        then linked.document->'ingredients' else '[]'::jsonb end) ingredient
      join public.recipe_versions v on v.workspace_id=p_workspace and v.id=(ingredient->>'subrecipeVersionId')::uuid
  )
  select jsonb_build_object('recipe',eligible.document,'versions',coalesce((
    select jsonb_agg(to_jsonb(v) order by v.id) from linked v where v.id is not null
  ),'[]'::jsonb)) from eligible where eligible.document is not null;
$$;

revoke all on function bakery.check_recipe_component_versions(),
  public.bakery_production_recipe_bundle(uuid,uuid) from public,anon,authenticated;
grant execute on function public.bakery_production_recipe_bundle(uuid,uuid) to service_role;
