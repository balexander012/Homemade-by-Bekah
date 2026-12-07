-- A sandbox order or a valid pickup without an email still has a canonical buyer.
alter table bakery.orders alter column email drop not null;

create function public.bakery_import_square_pickup(p_workspace uuid,p_id uuid,p_data jsonb,p_payment jsonb,p_event text default null)
returns text language plpgsql set search_path = '' as $$
begin
  insert into bakery.orders(id,workspace,buyer,email,pickup_at,items,total,test,status,input)
    values (p_id,p_workspace,p_data->>'buyer',p_data->>'email',(p_data->>'pickup')::timestamptz,
      p_data->'items',(p_data->>'amount')::int,(p_data->>'test')::boolean,'paying',p_data)
    on conflict (id) do nothing;
  if not exists(select 1 from bakery.orders where id=p_id and workspace=p_workspace and window_id is null
    and input->>'squareOrderId'=p_data->>'squareOrderId' and test=(p_data->>'test')::boolean)
    then raise exception 'Square order conflicts with an existing checkout' using errcode='23505'; end if;
  return public.bakery_apply_payment(p_workspace,p_id,p_payment,p_event);
end;
$$;

revoke all on function public.bakery_import_square_pickup(uuid,uuid,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.bakery_import_square_pickup(uuid,uuid,jsonb,jsonb,text) to service_role;

create function public.bakery_sandbox_pickups(p_workspace uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(pickup) order by pickup.pickup_at),'[]'::jsonb)
  from (
    select id, pickup_at, items, status from bakery.orders
    where workspace=p_workspace and test and status in ('paid','refunded') and input ? 'squareOrderId'
    order by pickup_at desc limit 25
  ) pickup;
$$;

revoke all on function public.bakery_sandbox_pickups(uuid) from public,anon,authenticated;
grant execute on function public.bakery_sandbox_pickups(uuid) to service_role;
