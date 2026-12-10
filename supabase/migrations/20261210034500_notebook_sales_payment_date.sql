-- Recognize sales on the payment day, independently of the planned pickup.
create or replace function public.bakery_notebook_paid_orders(p_workspace uuid,p_actor uuid,p_from date,p_until date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with paid as (
    select o.*, f.fee_cents, f.refunded_cents, f.charged_cents, m.payment_method,
      (coalesce(f.charged_at,m.received_at,o.payment_updated_at) at time zone 'America/New_York')::date as report_day,
      d.details->'lines' as provider_lines,
      m.primary_input->'items' as manual_lines,
      coalesce(s.snapshot,bakery.order_material_snapshot(o)) as materials,
      f.payment_id is not null or m.received_at is not null as payment_verified
    from bakery.orders o left join bakery.square_financial_sales f on f.workspace=o.workspace and f.order_id=o.id
    left join bakery.manual_orders m on m.workspace=o.workspace and m.order_id=o.id
    left join bakery.square_order_details d on d.workspace=o.workspace and d.order_id=o.id
    left join bakery.notebook_order_cost_snapshots s on s.workspace=o.workspace and s.order_id=o.id
    where o.workspace=p_workspace and not o.test and o.status in ('paid','refunded')
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'day',report_day,'buyer',buyer,'total',total,'refund',refund,
    'feeCents',fee_cents,'paymentVerified',payment_verified,'paymentMethod',payment_method,'collected',charged_cents,
    'providerLines',provider_lines,'manualLines',manual_lines,'lines',items,'materials',materials) order by report_day,id),'[]')
  from paid where report_day between p_from and p_until
    and exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor);
$$;
