-- Let a signed-in kitchen member retain an incomplete recovery as an editable recipe version.
-- Review status, the original submitted payload, and existing approvals stay intact.
create function public.keep_baking_recipe_import_draft(import_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  entry public.recipe_imports;
  w uuid;
  doc jsonb;
  recipe_ref uuid;
  draft_ref uuid;
  previous uuid;
  preferred uuid;
  matching_version uuid;
  explicit_ref uuid;
  names text[];
  keys text[];
  candidates uuid[];
begin
  select workspace_id into w from public.recipe_imports where id=import_id;
  if not found or auth.uid() is null or auth.jwt()->>'client_id' is not null or not public.is_baking_member(w) then
    raise exception 'Workspace access required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('baking-recipe-import:' || w::text,0));
  select * into strict entry from public.recipe_imports where id=import_id and workspace_id=w for update;
  doc:=entry.payload->'recipe';
  if entry.status not in ('incomplete','ready_for_review') or entry.payload->>'kind' is distinct from 'recipe'
    or jsonb_typeof(doc) is distinct from 'object' or doc->>'status' is distinct from 'Draft'
    or nullif(btrim(doc->>'name'),'') is null
    or jsonb_typeof(doc->'ingredients') is distinct from 'array' or jsonb_typeof(doc->'steps') is distinct from 'array'
    then raise exception 'Choose a pending recipe draft' using errcode='22023'; end if;
  if entry.version_id is not null then return entry.version_id; end if;

  names:=array(select distinct baking_import.name_key(alias) from (
    select doc->>'name' as alias union all select value from jsonb_array_elements_text(coalesce(entry.payload->'aliases','[]'))
  ) proposed where baking_import.name_key(alias)<>'');
  keys:=array['recipe:' || (entry.payload->>'recipeKey')] || array(select 'name:' || n from unnest(names) n);
  if entry.payload ? 'sourceKey' then keys:=keys || ('source:' || (entry.payload->>'sourceKey')); end if;
  explicit_ref:=nullif(entry.payload->>'existingRecipeId','')::uuid;
  if explicit_ref is not null and not exists(select 1 from public.recipes where workspace_id=w and id=explicit_ref) then
    raise exception 'The matching recipe is unavailable in this workspace' using errcode='23514';
  end if;
  select array_agg(distinct target.recipe_id) into candidates from (
    select r.id as recipe_id from public.recipes r where r.workspace_id=w and r.id in (explicit_ref,entry.recipe_id)
    union
    select k.recipe_id from baking_import.recipe_keys k where k.workspace_id=w and k.key=any(keys)
    union
    select v.recipe_id from public.recipe_versions v where v.workspace_id=w and baking_import.name_key(v.document->>'name')=any(names)
  ) target;
  if cardinality(candidates)>1 then
    raise exception 'More than one recipe matches this import. Resolve the duplicate names before saving.' using errcode='23514';
  end if;
  recipe_ref:=candidates[1];
  if recipe_ref is not null then
    perform 1 from public.recipes where workspace_id=w and id=recipe_ref for update;
    select a.version_id into preferred from public.recipe_approvals a where a.workspace_id=w and a.recipe_id=recipe_ref;
    select v.id into previous from public.recipe_versions v where v.workspace_id=w and v.recipe_id=recipe_ref
      order by (v.id=preferred) desc nulls last,v.created_at desc,v.id desc limit 1;
    select v.id into matching_version from public.recipe_versions v where v.workspace_id=w and v.recipe_id=recipe_ref
      and baking_import.formula(v.document)=baking_import.formula(doc)
      order by (v.id=preferred) desc nulls last,v.created_at desc,v.id desc limit 1;
  end if;
  if matching_version is null then
    recipe_ref:=coalesce(recipe_ref,gen_random_uuid());
    draft_ref:=gen_random_uuid();
    perform public.save_recipe_version(w,recipe_ref,draft_ref,doc);
  end if;
  insert into baking_import.recipe_keys(workspace_id,key,recipe_id)
    select w,k,recipe_ref from unnest(keys) as k on conflict do nothing;
  update public.recipe_imports set recipe_id=recipe_ref,version_id=draft_ref,
    baseline_approval_id=preferred,previous_version_id=previous where id=entry.id and workspace_id=w;
  return coalesce(draft_ref,matching_version);
end;
$$;

revoke all on function public.keep_baking_recipe_import_draft(uuid) from public,anon,authenticated;
grant execute on function public.keep_baking_recipe_import_draft(uuid) to authenticated;
