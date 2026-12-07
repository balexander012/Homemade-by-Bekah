create table bakery.inventory_items (
  id uuid primary key,
  workspace uuid not null references public.workspaces,
  kind text not null check (kind in ('ingredient','packaging')),
  name text not null check (length(trim(name)) between 1 and 100),
  base_unit text not null check (length(base_unit) between 1 and 30),
  preferred_brand text,
  preferred_store text,
  supplier text,
  pack_base_quantity numeric(18,6) check (pack_base_quantity>0),
  pack_label text,
  minimum_quantity numeric(18,6) not null default 0 check (minimum_quantity>=0),
  barcode text,
  legacy_key text,
  creation_input jsonb not null,
  quantity numeric(18,6) check (quantity>=0),
  last_counted_at timestamptz,
  revision integer not null default 0 check (revision>=0),
  active boolean not null default true,
  unique (workspace,id),
  unique (workspace,legacy_key)
);

create unique index inventory_name_per_unit on bakery.inventory_items(workspace,kind,lower(name),base_unit) where active;

create table bakery.inventory_conversions (
  workspace uuid not null,
  item_id uuid not null,
  name text not null check (length(name) between 1 and 100),
  unit text not null check (length(unit) between 1 and 30),
  base_per_unit numeric(18,8) not null check (base_per_unit>0),
  approved_by uuid not null,
  primary key (workspace,item_id,name,unit),
  unique (workspace,name,unit),
  foreign key (workspace,item_id) references bakery.inventory_items(workspace,id)
);

create table bakery.inventory_movements (
  workspace uuid not null,
  id uuid not null,
  item_id uuid not null,
  actor uuid not null,
  kind text not null check (kind in ('initial','count','receive','bake','pack','waste','expired','return','correction')),
  quantity_delta numeric(18,6) not null,
  balance_after numeric(18,6) not null check (balance_after>=0),
  cost_cents bigint check (cost_cents>=0),
  supplier text,
  lot_reference text,
  expires_on date,
  batch_id uuid,
  note text,
  input jsonb not null,
  at timestamptz not null default clock_timestamp(),
  primary key (workspace,id),
  foreign key (workspace,item_id) references bakery.inventory_items(workspace,id)
);

create index inventory_movement_history on bakery.inventory_movements(workspace,item_id,at desc);

create table bakery.inventory_allocations (
  workspace uuid not null,
  item_id uuid not null,
  requirement uuid not null,
  needed_on date not null,
  reserved numeric(18,6) not null check (reserved>=0),
  consumed numeric(18,6) not null default 0 check (consumed>=0 and consumed<=reserved),
  released_at timestamptz,
  primary key (workspace,item_id,requirement),
  foreign key (workspace,item_id) references bakery.inventory_items(workspace,id)
);

alter table bakery.inventory_items enable row level security;
alter table bakery.inventory_conversions enable row level security;
alter table bakery.inventory_movements enable row level security;
alter table bakery.inventory_allocations enable row level security;
revoke all on bakery.inventory_items,bakery.inventory_conversions,bakery.inventory_movements,bakery.inventory_allocations
  from public,anon,authenticated;
grant select,insert,update on bakery.inventory_items,bakery.inventory_allocations to service_role;
grant select,insert on bakery.inventory_conversions,bakery.inventory_movements to service_role;

create function public.bakery_add_inventory_item(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  existing bakery.stock;
  prior bakery.inventory_items;
  normalized_name text := lower(trim(p_data->>'name'));
  legacy text := p_data->>'legacyKey';
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text || '/' || p_id::text,0));
  select * into prior from bakery.inventory_items where id=p_id and workspace=p_workspace;
  if found then
    if prior.creation_input<>p_data then raise exception 'This inventory item reference is already used' using errcode='23505'; end if;
    return;
  end if;
  if legacy is not null then
    select * into existing from bakery.stock where workspace=p_workspace and key=legacy for update;
    if not found or normalized_name is distinct from (legacy::jsonb->>0)
      or p_data->>'unit' is distinct from (legacy::jsonb->>1)
      then raise exception 'Choose the exact existing stock name and unit' using errcode='23514'; end if;
  end if;
  insert into bakery.inventory_items
    (id,workspace,kind,name,base_unit,preferred_brand,preferred_store,supplier,pack_base_quantity,pack_label,
      minimum_quantity,barcode,legacy_key,creation_input,quantity,last_counted_at)
    values(p_id,p_workspace,p_data->>'kind',trim(p_data->>'name'),p_data->>'unit',p_data->>'brand',p_data->>'store',
      p_data->>'supplier',(p_data->>'packQuantity')::numeric,p_data->>'packLabel',
      coalesce((p_data->>'minimum')::numeric,0),p_data->>'barcode',legacy,p_data,existing.quantity,null);
  insert into bakery.inventory_conversions(workspace,item_id,name,unit,base_per_unit,approved_by)
    values(p_workspace,p_id,normalized_name,p_data->>'unit',1,p_actor);
  if legacy is not null then
    insert into bakery.inventory_movements(workspace,id,item_id,actor,kind,quantity_delta,balance_after,input)
      values(p_workspace,gen_random_uuid(),p_id,p_actor,'initial',existing.quantity,existing.quantity,
        jsonb_build_object('legacyKey',legacy,'legacyRevision',existing.revision));
  end if;
end;
$$;

create function public.bakery_add_inventory_conversion(p_workspace uuid,p_actor uuid,p_item uuid,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  insert into bakery.inventory_conversions(workspace,item_id,name,unit,base_per_unit,approved_by)
    values(p_workspace,p_item,lower(trim(p_data->>'name')),p_data->>'unit',(p_data->>'factor')::numeric,p_actor)
    on conflict do nothing;
  if not exists(select 1 from bakery.inventory_conversions c where c.workspace=p_workspace and c.item_id=p_item
    and c.name=lower(trim(p_data->>'name')) and c.unit=p_data->>'unit' and c.base_per_unit=(p_data->>'factor')::numeric)
    then raise exception 'An approved conversion already exists for this name and unit' using errcode='23505'; end if;
end;
$$;

create function public.bakery_move_inventory(p_workspace uuid,p_actor uuid,p_item uuid,p_id uuid,p_revision int,p_data jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  inventory bakery.inventory_items;
  prior bakery.inventory_movements;
  allocation bakery.inventory_allocations;
  movement_kind text := p_data->>'kind';
  change numeric(18,6) := (p_data->>'quantity')::numeric;
  next_quantity numeric(18,6);
  batch uuid := (p_data->>'batchId')::uuid;
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into inventory from bakery.inventory_items where workspace=p_workspace and id=p_item and active for update;
  if not found then raise exception 'Inventory item is unavailable' using errcode='23514'; end if;
  select * into prior from bakery.inventory_movements where workspace=p_workspace and id=p_id;
  if found then
    if prior.item_id<>p_item or prior.actor<>p_actor or prior.input<>p_data
      then raise exception 'This inventory operation is already in use' using errcode='23505'; end if;
    return jsonb_build_object('replay',true,'quantity',prior.balance_after);
  end if;
  if inventory.revision<>p_revision then raise exception 'Refresh the stock count before saving this change' using errcode='40001'; end if;
  if movement_kind is null or movement_kind not in ('count','receive','bake','pack','waste','expired','return','correction')
    or change is null or (movement_kind='count' and change<0) or (movement_kind not in ('count','correction') and change<=0)
    or (movement_kind in ('bake','pack') and batch is null)
    or (movement_kind<>'receive' and (p_data->>'costCents') is not null)
    then raise exception 'Enter a valid stock movement' using errcode='23514'; end if;
  if inventory.quantity is null and movement_kind<>'count'
    then raise exception 'Count current stock before recording movements' using errcode='23514'; end if;
  if movement_kind='count' then
    next_quantity:=change;
    change:=change-coalesce(inventory.quantity,0);
  else
    if movement_kind in ('bake','pack','waste','expired','return') then change:=-change; end if;
    next_quantity:=inventory.quantity+change;
  end if;
  if next_quantity<0 then raise exception 'This movement would make physical stock negative' using errcode='23514'; end if;
  if movement_kind in ('bake','pack') then
    select * into allocation from bakery.inventory_allocations
      where workspace=p_workspace and item_id=p_item and requirement=batch for update;
    if found then
      update bakery.inventory_allocations set consumed=least(reserved,consumed-change)
        where workspace=p_workspace and item_id=p_item and requirement=batch and released_at is null;
    end if;
  end if;
  insert into bakery.inventory_movements
    (workspace,id,item_id,actor,kind,quantity_delta,balance_after,cost_cents,supplier,lot_reference,expires_on,batch_id,note,input)
    values(p_workspace,p_id,p_item,p_actor,case when inventory.quantity is null then 'initial' else movement_kind end,
      change,next_quantity,(p_data->>'costCents')::bigint,p_data->>'supplier',p_data->>'lot',
      (p_data->>'expiresOn')::date,batch,p_data->>'note',p_data);
  update bakery.inventory_items
    set quantity=next_quantity,revision=revision+1,
      last_counted_at=case when movement_kind='count' then clock_timestamp() else last_counted_at end
    where workspace=p_workspace and id=p_item;
  return jsonb_build_object('replay',false,'quantity',next_quantity);
end;
$$;

create function public.bakery_inventory_snapshot(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg((to_jsonb(i)-'creation_input'-'workspace') || jsonb_build_object(
      'last_movement_at',(select max(m.at) from bakery.inventory_movements m where m.workspace=i.workspace and m.item_id=i.id),
      'reserved',coalesce((select sum(a.reserved-a.consumed) from bakery.inventory_allocations a
        where a.workspace=i.workspace and a.item_id=i.id and a.released_at is null),0),
      'last_purchase',(select jsonb_build_object('quantity',m.quantity_delta,'costCents',m.cost_cents,'at',m.at)
        from bakery.inventory_movements m where m.workspace=i.workspace and m.item_id=i.id and m.kind='receive' order by m.at desc limit 1))
      order by i.name,i.base_unit) from bakery.inventory_items i where i.workspace=p_workspace and i.active),'[]'::jsonb),
    'conversions',coalesce((select jsonb_agg(to_jsonb(c)-'workspace'-'approved_by')
      from bakery.inventory_conversions c where c.workspace=p_workspace),'[]'::jsonb),
    'legacy',coalesce((select jsonb_agg(to_jsonb(s)-'workspace' order by s.key) from bakery.stock s
      where s.workspace=p_workspace and not exists(select 1 from bakery.inventory_items i
        where i.workspace=p_workspace and i.legacy_key=s.key)),'[]'::jsonb)
  );
$$;

revoke all on function public.bakery_add_inventory_item(uuid,uuid,uuid,jsonb),
  public.bakery_add_inventory_conversion(uuid,uuid,uuid,jsonb),public.bakery_move_inventory(uuid,uuid,uuid,uuid,int,jsonb),
  public.bakery_inventory_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.bakery_add_inventory_item(uuid,uuid,uuid,jsonb),
  public.bakery_add_inventory_conversion(uuid,uuid,uuid,jsonb),public.bakery_move_inventory(uuid,uuid,uuid,uuid,int,jsonb),
  public.bakery_inventory_snapshot(uuid) to service_role;

create function bakery.protect_migrated_counts()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists(select 1 from bakery.inventory_items where workspace=new.workspace and legacy_key=new.key) then
    raise exception 'Update this stock count in Inventory' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger protect_linked_stock before insert or update on bakery.stock
  for each row execute function bakery.protect_migrated_counts();
revoke all on function bakery.protect_migrated_counts() from public,anon,authenticated;
grant execute on function bakery.protect_migrated_counts() to service_role;
