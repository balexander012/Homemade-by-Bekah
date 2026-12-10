-- Read order and batch progress together so forecasts use the recorded kitchen work.
create function public.bakery_production_dashboard(p_workspace uuid,p_show_packing boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  with original as (
    select case when p_show_packing then public.bakery_packing_dashboard(p_workspace)
      else public.bakery_snapshot(p_workspace) end as data
  ), order_rows as (
    select ordinals.row,ordinals.seq
    from original cross join lateral jsonb_array_elements(original.data->'orders') with ordinality ordinals(row,seq)
  ), requirements as (
    select r.*,coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'status',b.status,
      'target',b.target,'scheduled_on',b.scheduled_on,'actual_yield',b.actual_yield,'yield_waste',b.yield_waste,
      'usage_recorded_at',b.usage_recorded_at) order by b.scheduled_on,b.id)
      from bakery.production_batches b where b.workspace=r.workspace and b.requirement=r.id and b.status<>'canceled'),
      '[]'::jsonb) as batches
    from bakery.production_requirements r join order_rows o on r.order_id=(o.row->>'id')::uuid
    where r.workspace=p_workspace and (r.units_required>0 or r.needs_review)
  ), orders as (
    select o.row || jsonb_build_object('production',coalesce((
      select jsonb_agg(to_jsonb(r)-'workspace'-'order_id'-'pickup_at' order by r.line_id,r.version_id)
      from requirements r where r.order_id=(o.row->>'id')::uuid
    ),'[]'::jsonb)) as row,o.seq from order_rows o
  )
  select jsonb_set(original.data,'{orders}',coalesce((select jsonb_agg(orders.row order by orders.seq) from orders),'[]'::jsonb))
    || jsonb_build_object('batchCommitments',coalesce((
      select jsonb_agg(jsonb_build_object('batchId',b.id,'itemId',a.item_id,'day',a.needed_on,'quantity',a.reserved-a.consumed)
        order by a.needed_on,b.id,a.item_id)
      from bakery.inventory_allocations a join bakery.production_batches b on b.workspace=a.workspace and b.id=a.requirement
      where a.workspace=p_workspace and a.released_at is null and a.reserved>a.consumed and b.status in ('planned','active')
    ),'[]'::jsonb))
  from original;
$$;

create function public.bakery_inventory_demand(p_workspace uuid,p_show_production boolean,p_show_packing boolean,p_show_shopping boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.bakery_inventory_snapshot(p_workspace) || jsonb_build_object(
    'demand',case when p_show_production then public.bakery_production_dashboard(p_workspace,p_show_packing)
      when p_show_packing then public.bakery_packing_dashboard(p_workspace)
      else public.bakery_snapshot(p_workspace) end,
    'shopping',case when p_show_shopping then public.bakery_shopping_items(p_workspace) end
  );
$$;

create function bakery.track_production_progress()
returns trigger language plpgsql set search_path = '' as $$
declare finished bigint; pending bigint;
begin
  if old.usage_recorded_at is null and new.usage_recorded_at is not null then
    update bakery.inventory_allocations set released_at=new.usage_recorded_at
      where workspace=new.workspace and requirement=new.id and released_at is null;
  end if;
  if old.status=new.status or new.status<>'complete' then return new; end if;
  select coalesce(sum(actual_yield-yield_waste) filter(where status='complete'),0),
    coalesce(sum(target) filter(where status in ('planned','active')),0)
    into finished,pending from bakery.production_batches where workspace=new.workspace and requirement=new.requirement;
  update bakery.production_requirements set needs_review=true,revision=revision+1
    where workspace=new.workspace and id=new.requirement and not needs_review and pending>greatest(0,units_required-finished);
  return new;
end;
$$;

create trigger track_production_progress after update of status,usage_recorded_at on bakery.production_batches
  for each row execute function bakery.track_production_progress();

update bakery.inventory_allocations a set released_at=b.usage_recorded_at
  from bakery.production_batches b where b.workspace=a.workspace and b.id=a.requirement
    and b.usage_recorded_at is not null and a.released_at is null;

create function public.bakery_review_production(p_workspace uuid,p_actor uuid,p_id uuid,p_revision int)
returns void language plpgsql security definer set search_path = '' as $$
declare
  demand bakery.production_requirements;
  finished bigint;
  pending bigint;
  after_pickup boolean;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into demand from bakery.production_requirements where workspace=p_workspace and id=p_id for update;
  if not found or demand.revision is distinct from p_revision or not demand.needs_review then
    raise exception 'Refresh the current production requirement before completing review' using errcode='40001'; end if;

  select coalesce(sum(actual_yield-yield_waste) filter(where status='complete'),0),
    coalesce(sum(target) filter(where status in ('planned','active')),0),
    coalesce(bool_or(scheduled_on>(demand.pickup_at at time zone 'America/New_York')::date)
      filter(where status in ('planned','active')),false)
    into finished,pending,after_pickup
    from bakery.production_batches where workspace=p_workspace and requirement=p_id;
  if after_pickup or pending>greatest(demand.units_required-finished,0) then
    raise exception 'Review batch dates and quantities before confirming the revised production plan' using errcode='23514'; end if;
  if demand.units_required>0 and public.bakery_production_recipe(p_workspace,p_id) is null then
    raise exception 'Confirm the current recipe mapping before resuming production' using errcode='23514'; end if;

  update bakery.production_requirements set needs_review=false,revision=revision+1 where workspace=p_workspace and id=p_id;
  insert into bakery.audit(workspace,actor,action,reference) values(p_workspace,p_actor,'review_production',p_id::text);
end;
$$;

revoke all on function public.bakery_production_dashboard(uuid,boolean),
  public.bakery_inventory_demand(uuid,boolean,boolean,boolean),bakery.track_production_progress(),
  public.bakery_review_production(uuid,uuid,uuid,int) from public,anon,authenticated;
grant execute on function public.bakery_production_dashboard(uuid,boolean),
  public.bakery_inventory_demand(uuid,boolean,boolean,boolean),
  public.bakery_review_production(uuid,uuid,uuid,int) to service_role;
