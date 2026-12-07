create table bakery.checkout_catalog (
  workspace uuid not null references public.workspaces,
  id text not null check(id ~ '^[a-z0-9][a-z0-9_-]{0,99}$'),
  label text not null check(length(trim(label)) between 1 and 100),
  square_variation_id text not null check(square_variation_id ~ '^[a-zA-Z0-9_-]{1,100}$'),
  selection_size integer not null default 0 check(selection_size between 0 and 100),
  flavors jsonb not null default '{}'::jsonb check(jsonb_typeof(flavors)='object'),
  active boolean not null default true,
  revision integer not null default 0,
  primary key(workspace,id)
);
alter table bakery.checkout_catalog enable row level security;
revoke all on bakery.checkout_catalog from public,anon,authenticated;
grant select,insert,update on bakery.checkout_catalog to service_role;

create function public.bakery_edit_checkout_variant(p_workspace uuid,p_actor uuid,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  previous bakery.checkout_catalog;
  expected int := (p_data->>'revision')::int;
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text || '/catalog',0));
  select * into previous from bakery.checkout_catalog where workspace=p_workspace and id=p_data->>'id' for update;
  if (found and previous.revision<>expected) or (not found and expected<>-1) then
    raise exception 'Reload catalog before applying changes' using errcode='40001';
  end if;
  if ((p_data->>'size')::int=0 and p_data->'flavors'<>'{}'::jsonb)
    or ((p_data->>'size')::int>0 and p_data->'flavors'='{}'::jsonb)
    then raise exception 'Set valid flavor choices for this product size' using errcode='23514'; end if;
  insert into bakery.checkout_catalog as c(workspace,id,label,square_variation_id,selection_size,flavors,active)
    values(p_workspace,p_data->>'id',p_data->>'label',p_data->>'variationId',(p_data->>'size')::int,
      p_data->'flavors',(p_data->>'active')::boolean)
    on conflict(workspace,id) do update set label=excluded.label,square_variation_id=excluded.square_variation_id,
      selection_size=excluded.selection_size,flavors=excluded.flavors,active=excluded.active,revision=c.revision+1;
  insert into bakery.audit(workspace,actor,action,reference)
    values(p_workspace,p_actor,'checkout_catalog_updated',p_data->>'id');
end;
$$;

create function public.bakery_checkout_catalog(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(c)-'workspace' order by c.label,c.id),'[]'::jsonb)
  from bakery.checkout_catalog c where c.workspace=p_workspace;
$$;

create function public.bakery_public_checkout_catalog(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('availability',public.bakery_availability(p_workspace),'items',
    coalesce((select jsonb_agg(to_jsonb(c)-'workspace' order by c.label,c.id)
      from bakery.checkout_catalog c where c.workspace=p_workspace and c.active),'[]'::jsonb));
$$;

create or replace function bakery.window_availability(w bakery.windows)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id',w.id,'label',w.label,'opensAt',w.opens_at,'closesAt',w.closes_at,
    'revision',w.revision,'open',w.state='open' and now()>=w.opens_at and now()<w.closes_at,
    'variants',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',v.id,'label',v.label,'price',v.price,
        'available',w.state='open' and now()>=w.opens_at and now()<w.closes_at
          and not v.sold_out and v.capacity > coalesce((
            select sum((line->>'quantity')::int - coalesce((o.cancelled_lines->>(line->>'id'))::int,0))
            from bakery.orders o cross join lateral jsonb_array_elements(o.items) line
            where o.window_id=w.id and not o.test and coalesce(line->>'variantId',line->>'id')=v.id
              and (o.status='paying' or (o.cancelled_at is null and
                (o.status in ('paid','refunded') or (o.status='held' and o.expires_at>now()))))
          ),0)
      ) order by v.label,v.id) from bakery.variants v where v.window_id=w.id
    ),'[]'::jsonb),
    'slots',coalesce((
      select jsonb_agg(s.pickup_at order by s.pickup_at)
      from bakery.slots s where s.window_id=w.id and s.pickup_at>now()
        and s.capacity>(select count(*) from bakery.orders o where o.window_id=w.id and not o.test
          and o.pickup_at=s.pickup_at and (o.status='paying' or (o.cancelled_at is null and (
            (o.status='held' and o.expires_at>now()) or
            (o.status in ('paid','refunded') and exists(select 1 from jsonb_array_elements(o.items) i
              where (i->>'quantity')::int>coalesce((o.cancelled_lines->>(i->>'id'))::int,0)))))))
    ),'[]'::jsonb)
  );
$$;

create or replace function public.bakery_reserve(p_workspace uuid,p_id uuid,p_window uuid,p_data jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  w bakery.windows;
  existing bakery.orders;
  v bakery.variants;
  slot bakery.slots;
  selection record;
  pickup timestamptz := (p_data->>'pickup')::timestamptz;
  line_items jsonb := '[]';
  amount bigint := 0;
  used integer;
begin
  select * into w from bakery.windows where id=p_window and workspace=p_workspace for update;
  if not found then raise exception 'Ordering is closed' using errcode='23514'; end if;
  select * into existing from bakery.orders where id=p_id;
  if found then
    if existing.workspace<>p_workspace or existing.window_id is distinct from p_window or existing.input is distinct from p_data then
      raise exception 'Checkout reference already in use' using errcode='23505';
    end if;
    return jsonb_build_object('id',existing.id,'amount',existing.total,'status',
      case when existing.status='held' and existing.cancelled_at is not null then 'cancelled'
        when existing.status='held' and existing.expires_at<=clock_timestamp() then 'expired' else existing.status end);
  end if;
  if w.state<>'open' or clock_timestamp()<w.opens_at or clock_timestamp()>=w.closes_at
    then raise exception 'Ordering is closed' using errcode='23514'; end if;
  select * into slot from bakery.slots where window_id=w.id and pickup_at=pickup;
  if not found or pickup<=clock_timestamp() or slot.capacity <= (
    select count(*) from bakery.orders o where o.window_id=w.id and o.pickup_at=pickup and not o.test
      and (o.status='paying' or (o.cancelled_at is null and (
        (o.status='held' and o.expires_at>clock_timestamp()) or
        (o.status in ('paid','refunded') and exists(select 1 from jsonb_array_elements(o.items) i
          where (i->>'quantity')::int>coalesce((o.cancelled_lines->>(i->>'id'))::int,0)))))))
    then raise exception 'Pickup time is no longer available' using errcode='23514'; end if;
  for selection in select key id,value::integer quantity from jsonb_each_text(p_data->'items') loop
    select * into v from bakery.variants where window_id=w.id and id=selection.id;
    if not found or v.sold_out or selection.quantity not between 1 and 1000 then
      raise exception 'Item is unavailable' using errcode='23514'; end if;
    select coalesce(sum((item->>'quantity')::int-coalesce((o.cancelled_lines->>(item->>'id'))::int,0)),0) into used
      from bakery.orders o cross join lateral jsonb_array_elements(o.items) item where o.window_id=w.id and not o.test
      and coalesce(item->>'variantId',item->>'id')=selection.id and (o.status='paying' or (o.cancelled_at is null and
          (o.status in ('paid','refunded') or (o.status='held' and o.expires_at>clock_timestamp()))));
    if v.capacity-used<selection.quantity then raise exception 'Item is sold out' using errcode='23514'; end if;
    amount := amount + v.price::bigint * selection.quantity;
    line_items := line_items || jsonb_build_array(jsonb_build_object(
      'id',v.id,'label',v.label,'quantity',selection.quantity,'mapping',v.mapping));
  end loop;
  if amount not between 1 and 100000000 then raise exception 'Invalid checkout total' using errcode='23514'; end if;
  insert into bakery.orders(id,workspace,window_id,buyer,email,pickup_at,items,total,test,status,expires_at,input)
    values(p_id,p_workspace,w.id,p_data->>'buyer',p_data->>'email',pickup,line_items,amount,false,'held',
      clock_timestamp()+interval '10 minutes',p_data);
  return jsonb_build_object('id',p_id,'amount',amount,'status','held');
end;
$$;

create or replace function public.bakery_begin_payment(p_workspace uuid,p_id uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  o bakery.orders;
  w bakery.windows;
begin
  select * into o from bakery.orders where id=p_id and workspace=p_workspace;
  if not found or o.window_id is null then raise exception 'Reservation not found' using errcode='23514'; end if;
  select * into w from bakery.windows where id=o.window_id for update;
  select * into o from bakery.orders where id=p_id for update;
  if o.status='held' then
    if o.cancelled_at is not null or o.expires_at<=clock_timestamp() or w.state<>'open' or clock_timestamp()>=w.closes_at or clock_timestamp()>=o.pickup_at
      or not exists(select 1 from bakery.slots where window_id=w.id and pickup_at=o.pickup_at and capacity>0)
      or exists(select 1 from jsonb_array_elements(o.items) i join bakery.variants v
        on v.window_id=w.id and v.id=coalesce(i->>'variantId',i->>'id') where v.sold_out or v.capacity=0)
      then raise exception 'Reservation is no longer available' using errcode='23514'; end if;
    update bakery.orders set status='paying' where id=o.id returning * into o;
  end if;
  return jsonb_build_object('id',o.id,'amount',o.total,'status',o.status,'idempotencyKey',o.id);
end;
$$;

create function public.bakery_reserve_structured(p_workspace uuid,p_id uuid,p_window uuid,p_data jsonb)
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
    for choice in select key,value from jsonb_each_text(selection.data->'flavors') order by key loop
      if not (catalog.flavors ? choice.key) or choice.value::int not between 1 and catalog.selection_size
        then raise exception 'Choose a valid flavor allocation' using errcode='23514'; end if;
      option_count:=option_count+choice.value::int;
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
      'flavors',selection.data->'flavors','quantity',(selection.data->>'quantity')::int,
      'unitPriceCents',priced.price,'mapping',case when option_count=0 then priced.mapping else null end
    ));
  end loop;
  update bakery.orders set items=slots where workspace=p_workspace and id=p_id;
  return result || jsonb_build_object('quotedItems',slots);
end;
$$;

revoke all on function public.bakery_edit_checkout_variant(uuid,uuid,jsonb),
  public.bakery_checkout_catalog(uuid),public.bakery_public_checkout_catalog(uuid),
  public.bakery_reserve_structured(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.bakery_edit_checkout_variant(uuid,uuid,jsonb),
  public.bakery_checkout_catalog(uuid),public.bakery_public_checkout_catalog(uuid),
  public.bakery_reserve_structured(uuid,uuid,uuid,jsonb) to service_role;
grant delete on bakery.push_devices to service_role;
