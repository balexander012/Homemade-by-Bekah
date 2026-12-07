create table bakery.shopping_items (
  workspace uuid not null references public.workspaces,
  id uuid not null,
  item_id uuid,
  label text not null check(length(trim(label)) between 1 and 100),
  needed_on date not null,
  store text,
  quantity numeric(18,6) check(quantity>0),
  pack_count integer check(pack_count>0),
  estimate_cents bigint check(estimate_cents>=0),
  state text not null default 'planned' check(state in ('planned','purchased','received','canceled')),
  received_quantity numeric(18,6),
  cost_cents bigint check(cost_cents>=0),
  expected_on date,
  note text,
  source_key text,
  revision integer not null default 0,
  updated_at timestamptz not null default clock_timestamp(),
  primary key(workspace,id),
  unique(workspace,source_key),
  foreign key(workspace,item_id) references bakery.inventory_items(workspace,id)
);
create index bakery_shopping_due on bakery.shopping_items(workspace,needed_on);
alter table bakery.shopping_items enable row level security;
revoke all on bakery.shopping_items from public,anon,authenticated;
grant select,insert,update on bakery.shopping_items to service_role;

create function public.bakery_shopping_items(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(q)-'workspace' order by q.store nulls last,q.needed_on,q.label),'[]'::jsonb)
  from (select q.* from bakery.shopping_items q where workspace=p_workspace and state<>'canceled'
    and (state<>'received' or updated_at>now()-interval '90 days') order by needed_on,id limit 200) q;
$$;

create function public.bakery_save_shopping_item(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  item uuid := (p_data->>'item')::uuid;
  needed date := (p_data->>'neededOn')::date;
  automated boolean := coalesce((p_data->>'suggested')::boolean,false);
  source text;
  existing bakery.shopping_items;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into existing from bakery.shopping_items where workspace=p_workspace and id=p_id;
  if found then
    if existing.item_id is not distinct from item and existing.label=p_data->>'label' and existing.needed_on=needed then return; end if;
    raise exception 'This shopping entry reference is already used' using errcode='23505';
  end if;
  if automated then
    if item is null or (p_data->>'quantity')::numeric is null then
      raise exception 'A suggested purchase needs a valid inventory item and quantity' using errcode='23514'; end if;
    source:=item::text || '/' || needed::text;
  end if;
  insert into bakery.shopping_items as q(workspace,id,item_id,label,needed_on,store,quantity,pack_count,estimate_cents,source_key,note)
    values(p_workspace,p_id,item,p_data->>'label',needed,p_data->>'store',(p_data->>'quantity')::numeric,
      (p_data->>'packs')::int,(p_data->>'estimateCents')::bigint,source,p_data->>'note')
    on conflict(workspace,source_key) do update set quantity=excluded.quantity,
      pack_count=excluded.pack_count,estimate_cents=excluded.estimate_cents,revision=q.revision+1,updated_at=clock_timestamp()
    where q.state='planned';
end;
$$;

create function public.bakery_update_shopping_item(p_workspace uuid,p_actor uuid,p_id uuid,p_revision int,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  row bakery.shopping_items;
  inventory bakery.inventory_items;
  desired text := p_data->>'state';
  received numeric := (p_data->>'received')::numeric;
  cost bigint := (p_data->>'costCents')::bigint;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  select * into row from bakery.shopping_items where workspace=p_workspace and id=p_id for update;
  if not found then raise exception 'Shopping item is unavailable' using errcode='23514'; end if;
  if row.state='received' and desired='received' and row.received_quantity=received and row.cost_cents is not distinct from cost and exists(
    select 1 from bakery.inventory_movements m where m.workspace=p_workspace and m.id=p_id and
      m.input->>'lot' is not distinct from p_data->>'receipt' and m.input->>'note' is not distinct from p_data->>'note'
  ) then return; end if;
  if row.revision<>p_revision then raise exception 'Reload the shopping item before updating it' using errcode='40001'; end if;
  if row.state='planned' and desired='purchased' and (p_data->>'expectedOn')::date is not null then
    update bakery.shopping_items set state='purchased',expected_on=(p_data->>'expectedOn')::date,
      quantity=coalesce((p_data->>'bought')::numeric,quantity),cost_cents=cost,note=coalesce(p_data->>'note',note),revision=revision+1,updated_at=clock_timestamp()
      where workspace=p_workspace and id=p_id;
  elsif row.state='purchased' and desired='received' and received>0 then
    select * into inventory from bakery.inventory_items where workspace=p_workspace and id=row.item_id for update;
    if not found then raise exception 'Match this purchase to a stock item before receiving it' using errcode='23514'; end if;
    perform public.bakery_move_inventory(p_workspace,p_actor,row.item_id,p_id,inventory.revision,jsonb_build_object(
      'kind','receive','quantity',received,'costCents',cost,'supplier',row.store,'lot',p_data->>'receipt','note',p_data->>'note'
    ));
    update bakery.shopping_items set state='received',received_quantity=received,cost_cents=cost,
      note=coalesce(p_data->>'note',note),revision=revision+1,updated_at=clock_timestamp() where workspace=p_workspace and id=p_id;
  elsif row.state='planned' and desired='canceled' then
    update bakery.shopping_items set state='canceled',revision=revision+1,updated_at=clock_timestamp()
      where workspace=p_workspace and id=p_id;
  else
    raise exception 'The shopping item cannot make that change' using errcode='23514';
  end if;
end;
$$;

revoke all on function public.bakery_shopping_items(uuid),public.bakery_save_shopping_item(uuid,uuid,uuid,jsonb),
  public.bakery_update_shopping_item(uuid,uuid,uuid,int,jsonb) from public,anon,authenticated;
grant execute on function public.bakery_shopping_items(uuid),public.bakery_save_shopping_item(uuid,uuid,uuid,jsonb),
  public.bakery_update_shopping_item(uuid,uuid,uuid,int,jsonb) to service_role;
