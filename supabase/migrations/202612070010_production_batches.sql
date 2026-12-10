create table bakery.production_requirements (
  id uuid primary key default gen_random_uuid(),
  workspace uuid not null references public.workspaces,
  order_id uuid not null references bakery.orders,
  line_id text not null,
  version_id uuid not null references public.recipe_versions,
  pickup_at timestamptz not null,
  units_required integer not null check (units_required>=0),
  revision integer not null default 0,
  needs_review boolean not null default false,
  unique (workspace,id),
  unique (workspace,order_id,line_id,version_id)
);
create index production_requirements_upcoming on bakery.production_requirements(workspace,pickup_at)
  where units_required>0 or needs_review;

create table bakery.production_batches (
  id uuid not null,
  workspace uuid not null,
  requirement uuid not null,
  actor uuid not null,
  target integer not null check (target between 1 and 100000),
  scheduled_on date not null,
  status text not null check (status in ('planned','active','complete','canceled')),
  actual_yield integer check (actual_yield between 0 and 100000),
  yield_waste integer check (yield_waste between 0 and 100000),
  scheduled_locked boolean not null default false,
  revision integer not null default 0,
  started_at timestamptz,
  usage_recorded_at timestamptz,
  finished_at timestamptz,
  input jsonb not null,
  primary key (workspace,id),
  foreign key (workspace,requirement) references bakery.production_requirements(workspace,id)
);
create index production_batches_requirements on bakery.production_batches(workspace,requirement);

alter table bakery.production_requirements enable row level security;
alter table bakery.production_batches enable row level security;
revoke all on bakery.production_requirements,bakery.production_batches from public,anon,authenticated;
grant select,insert,update on bakery.production_requirements,bakery.production_batches to service_role;

create function bakery.refresh_production_requirements(p_order bakery.orders)
returns void language plpgsql set search_path = '' as $$
declare
  active_order boolean := not p_order.test and p_order.cancelled_at is null and
    (p_order.status='paid' or p_order.status='refunded' and p_order.refund_reviewed=p_order.refund);
begin
  with desired as (
    select line->>'id' as line_id,(part->>'versionId')::uuid as version_id,
      sum((part->>'units')::int * greatest(0,(line->>'quantity')::int-coalesce((p_order.cancelled_lines->>(line->>'id'))::int,0)))::int as units
    from jsonb_array_elements(p_order.items) line
    cross join lateral jsonb_array_elements(line->'mapping'->'parts') part
    where active_order and p_order.picked_up_at is null
      and exists(select 1 from public.recipe_approvals approval where approval.workspace_id=p_order.workspace
        and approval.version_id=(part->>'versionId')::uuid)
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

create function bakery.track_production_requirements()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform bakery.refresh_production_requirements(new);
  return new;
end;
$$;
create trigger track_bakery_production after insert or update of items,pickup_at,status,refund_reviewed,cancelled_lines,cancelled_at,picked_up_at
  on bakery.orders for each row execute function bakery.track_production_requirements();

-- Existing mapped pickups retain their immutable recipe versions. Backfill only actionable bookings.
do $$
declare o bakery.orders;
begin
  for o in select * from bakery.orders
    where not test and status in ('paid','refunded') and picked_up_at is null and cancelled_at is null
  loop
    perform bakery.refresh_production_requirements(o);
  end loop;
end;
$$;

create function public.bakery_production_snapshot(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(q)-'workspace' || jsonb_build_object('batches',coalesce(
    (select jsonb_agg((to_jsonb(b)-'workspace'-'actor'-'input') || jsonb_build_object(
      'unknown_supplies',coalesce(b.input->'unknownSupplies','[]'::jsonb),
      'allocations',coalesce((select jsonb_agg(jsonb_build_object(
        'item',i.id,'name',i.name,'unit',i.base_unit,'reserved',a.reserved,'consumed',a.consumed,'kind',i.kind) order by i.name)
        from bakery.inventory_allocations a join bakery.inventory_items i on i.workspace=a.workspace and i.id=a.item_id
        where a.workspace=b.workspace and a.requirement=b.id),'[]'::jsonb)) order by b.scheduled_on,b.id)
      from bakery.production_batches b where b.workspace=q.workspace and b.requirement=q.id),'[]'::jsonb))
    order by q.pickup_at,q.id),'[]'::jsonb)
  from (select r.* from bakery.production_requirements r
    where r.workspace=p_workspace and (r.units_required>0 or r.needs_review)
    order by r.pickup_at,r.id limit 150) q;
$$;

create function public.bakery_plan_batch(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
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
  if not exists(select 1 from public.recipe_approvals a where a.workspace_id=p_workspace and a.version_id=demand.version_id)
    then raise exception 'Approve the current recipe before planning a batch' using errcode='23514'; end if;
  insert into bakery.production_batches(workspace,id,requirement,actor,target,scheduled_on,status,input)
    values(p_workspace,p_id,demand.id,p_actor,target_units,scheduled,'planned',p_data);
  insert into bakery.inventory_allocations(workspace,item_id,requirement,needed_on,reserved)
    select p_workspace,(row->>'item')::uuid,p_id,scheduled,(row->>'quantity')::numeric
    from jsonb_array_elements(coalesce(p_data->'supplies','[]')) row;
end;
$$;

create function public.bakery_change_batch(p_workspace uuid,p_actor uuid,p_id uuid,p_revision int,p_data jsonb)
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
  elsif action='start' and batch.status='planned' and not demand.needs_review then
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

revoke all on function bakery.refresh_production_requirements(bakery.orders),bakery.track_production_requirements(),
  public.bakery_production_snapshot(uuid),public.bakery_plan_batch(uuid,uuid,uuid,jsonb),
  public.bakery_change_batch(uuid,uuid,uuid,int,jsonb) from public,anon,authenticated;
grant execute on function bakery.refresh_production_requirements(bakery.orders),bakery.track_production_requirements(),
  public.bakery_production_snapshot(uuid),public.bakery_plan_batch(uuid,uuid,uuid,jsonb),
  public.bakery_change_batch(uuid,uuid,uuid,int,jsonb) to service_role;


create function public.bakery_production_recipe(p_workspace uuid,p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select v.document from bakery.production_requirements r
  join public.recipe_versions v on v.workspace_id=r.workspace and v.id=r.version_id
  where r.workspace=p_workspace and r.id=p_id and exists(
    select 1 from public.recipe_approvals a where a.workspace_id=r.workspace and a.version_id=v.id
  );
$$;
revoke all on function public.bakery_production_recipe(uuid,uuid) from public,anon,authenticated;
grant execute on function public.bakery_production_recipe(uuid,uuid) to service_role;
