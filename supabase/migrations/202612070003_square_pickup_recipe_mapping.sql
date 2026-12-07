create function public.bakery_map_pickup_line(p_workspace uuid,p_actor uuid,p_order uuid,p_line text,p_mapping jsonb)
returns void language plpgsql set search_path = '' as $$
declare current_order bakery.orders;
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into current_order from bakery.orders
    where workspace=p_workspace and id=p_order and not test and status in ('paid','refunded')
      and picked_up_at is null and cancelled_at is null for update;
  if not found or not exists(select 1 from jsonb_array_elements(current_order.items) line
    where line->>'id'=p_line and line->'mapping'='null'::jsonb)
    then raise exception 'Refresh orders before mapping this item' using errcode='40001'; end if;
  if jsonb_array_length(p_mapping->'parts')<1 or exists (
    select 1 from jsonb_array_elements(p_mapping->'parts') part where not exists(
      select 1 from public.recipe_approvals a where a.workspace_id=p_workspace and a.version_id=(part->>'versionId')::uuid))
    then raise exception 'Choose an approved recipe from this kitchen' using errcode='23514'; end if;
  update bakery.orders set items=(
    select jsonb_agg(case when line->>'id'=p_line then jsonb_set(line,'{mapping}',p_mapping) else line end order by ord)
    from jsonb_array_elements(current_order.items) with ordinality as lines(line,ord)
  ) where id=p_order;
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'map_pickup_line',p_order::text || '/' || p_line);
end;
$$;

revoke all on function public.bakery_map_pickup_line(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.bakery_map_pickup_line(uuid,uuid,uuid,text,jsonb) to service_role;
