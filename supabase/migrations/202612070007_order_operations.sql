alter table bakery.orders
  add column kitchen_state text not null default 'new' check (kitchen_state in ('new','preparing','ready')),
  add column kitchen_revision int not null default 0 check (kitchen_revision>=0);

create index bakery_order_history on bakery.orders(workspace,pickup_at desc,id desc) where not test;

create function public.bakery_order_history(p_workspace uuid,p_filter jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with eligible as (
    select o.id,o.buyer,o.pickup_at,o.picked_up_at,o.cancelled_at,o.total,o.refund,o.status,o.items,
      coalesce(case when o.square_fulfillment_state='PREPARED' then 'ready' end,o.kitchen_state) as kitchen_state,
      o.kitchen_revision,o.square_fulfillment_state,o.refund_reviewed,o.cancelled_lines,
      o.input->>'squareOrderId' as square_order_id,(d.details->>'placedAt')::timestamptz as placed_at
    from bakery.orders o left join bakery.square_order_details d on d.workspace=o.workspace and d.order_id=o.id
    where o.workspace=p_workspace and not o.test and o.status in ('paid','paying','refunded','cancelled')
  ), displayed as (
    select e.* from eligible e
    where (
      coalesce(p_filter->>'view','upcoming')='all'
      or (p_filter->>'view'='completed' and picked_up_at is not null)
      or (p_filter->>'view'='canceled' and (cancelled_at is not null or status='cancelled'))
      or (p_filter->>'view'='refunded' and refund>0)
      or (p_filter->>'view'='review' and (status='paying' or refund>refund_reviewed))
      or (picked_up_at is null and cancelled_at is null and status in ('paid','refunded') and (
        p_filter->>'view'=kitchen_state
        or (p_filter->>'view'='today' and (pickup_at at time zone 'America/New_York')::date=(now() at time zone 'America/New_York')::date)
        or (p_filter->>'view'='upcoming' and (pickup_at at time zone 'America/New_York')::date>=(now() at time zone 'America/New_York')::date)
      )))
      and (
        nullif(p_filter->>'date','') is null
        or case when p_filter->>'dateField'='placed' then (placed_at at time zone 'America/New_York')::date
                else (pickup_at at time zone 'America/New_York')::date end = (p_filter->>'date')::date
      )
      and (nullif(p_filter->>'query','') is null
        or strpos(lower(buyer),lower(p_filter->>'query'))>0
        or strpos(lower(id::text),lower(p_filter->>'query'))>0
        or strpos(lower(square_order_id),lower(p_filter->>'query'))>0
        or exists(select 1 from jsonb_array_elements(items) i where strpos(lower(i->>'label'),lower(p_filter->>'query'))>0))
    order by pickup_at desc,id desc
    offset (coalesce((p_filter->>'page')::int,0)*25)
    limit 26
  )
  select coalesce(jsonb_agg(to_jsonb(displayed) order by pickup_at desc,id desc),'[]'::jsonb)
  from displayed;
$$;

create function public.bakery_order_details(p_workspace uuid,p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(o)-'input' || jsonb_build_object('square_order_id',o.input->>'squareOrderId','provider',d.details)
  from bakery.orders o left join bakery.square_order_details d on d.workspace=o.workspace and d.order_id=o.id
  where o.workspace=p_workspace and o.id=p_id and not o.test
    and o.status in ('paid','paying','refunded','cancelled');
$$;

create function public.bakery_kitchen_order_step(p_workspace uuid,p_actor uuid,p_id uuid,p_revision int,p_next text)
returns boolean language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  update bakery.orders o set kitchen_state=p_next,kitchen_revision=kitchen_revision+1
  where o.id=p_id and o.workspace=p_workspace and not o.test and o.kitchen_revision=p_revision
    and o.picked_up_at is null and o.cancelled_at is null
    and coalesce(o.square_fulfillment_state,'') not in ('PREPARED','COMPLETED','CANCELED','FAILED')
    and (o.status='paid' or (o.status='refunded' and o.refund_reviewed=o.refund))
    and exists(select 1 from jsonb_array_elements(o.items) line
      where (line->>'quantity')::int>coalesce((o.cancelled_lines->>(line->>'id'))::int,0))
    and ((o.kitchen_state='new' and p_next='preparing') or (o.kitchen_state='preparing' and p_next='ready'));
  if not found then return false; end if;
  insert into bakery.audit(workspace,actor,action,reference) values (p_workspace,p_actor,'kitchen_' || p_next,p_id::text);
  return true;
end;
$$;

revoke all on function public.bakery_order_history(uuid,jsonb),public.bakery_order_details(uuid,uuid),
  public.bakery_kitchen_order_step(uuid,uuid,uuid,int,text) from public,anon,authenticated;
grant execute on function public.bakery_order_history(uuid,jsonb),public.bakery_order_details(uuid,uuid),
  public.bakery_kitchen_order_step(uuid,uuid,uuid,int,text) to service_role;
