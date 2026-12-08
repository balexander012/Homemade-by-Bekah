-- Put the earliest work first before limiting and paging operational order lists.
create or replace function public.bakery_order_history(p_workspace uuid,p_filter jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with eligible as (
    select o.id,o.buyer,o.pickup_at,o.picked_up_at,o.cancelled_at,o.total,o.refund,o.status,o.items,
      coalesce(case when o.square_fulfillment_state='PREPARED' then 'ready' end,o.kitchen_state) as kitchen_state,
      o.kitchen_revision,o.square_fulfillment_state,o.refund_reviewed,o.cancelled_lines,
      coalesce(d.square_order_id,o.input->>'squareOrderId') as square_order_id,
      coalesce(m.placed_at,(d.details->>'placedAt')::timestamptz) as placed_at,
      m.channel as manual_channel,o.manual_confirmed_at
    from bakery.orders o left join bakery.square_order_details d on d.workspace=o.workspace and d.order_id=o.id
    left join bakery.manual_orders m on m.workspace=o.workspace and m.order_id=o.id
    where o.workspace=p_workspace and not o.test and (o.status in ('paid','paying','refunded','cancelled')
      or m.order_id is not null and o.status='held')
  ), displayed as (
    select e.* from eligible e
    where (
      coalesce(p_filter->>'view','upcoming')='all'
      or (p_filter->>'view'='completed' and picked_up_at is not null)
      or (p_filter->>'view'='canceled' and (cancelled_at is not null or status='cancelled'))
      or (p_filter->>'view'='refunded' and refund>0)
      or (p_filter->>'view'='review' and (status in ('held','paying') or refund>refund_reviewed))
      or (picked_up_at is null and cancelled_at is null and (status in ('paid','refunded') or manual_channel is not null and status='held') and (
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
    order by case when coalesce(p_filter->>'view','upcoming') in ('upcoming','today','new','preparing','ready')
      then pickup_at end asc nulls last,pickup_at desc,id desc
    offset (coalesce((p_filter->>'page')::int,0)*25)
    limit 26
  )
  select coalesce(jsonb_agg(to_jsonb(displayed) order by case when coalesce(p_filter->>'view','upcoming') in ('upcoming','today','new','preparing','ready')
      then pickup_at end asc nulls last,pickup_at desc,id desc),'[]'::jsonb)
  from displayed;
$$;
