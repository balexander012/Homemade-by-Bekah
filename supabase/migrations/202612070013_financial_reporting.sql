create table bakery.square_financial_sales (
  workspace uuid not null references public.workspaces,
  payment_id text not null,
  order_id uuid not null references bakery.orders,
  charged_at timestamptz,
  updated_at timestamptz not null,
  charged_cents bigint not null check(charged_cents>0),
  refunded_cents bigint not null check(refunded_cents>=0),
  item_subtotal_cents bigint,
  discount_cents bigint,
  tax_cents bigint,
  tip_cents bigint,
  service_charge_cents bigint,
  fee_cents bigint,
  primary key(workspace,payment_id),
  unique(workspace,order_id)
);
create index square_financial_sales_period on bakery.square_financial_sales(workspace,charged_at);

create table bakery.square_financial_refunds (
  workspace uuid not null,
  id text not null,
  payment_id text not null,
  status text not null check(status in ('PENDING','COMPLETED','REJECTED','FAILED')),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  refund_cents bigint not null check(refund_cents>0),
  fee_adjustment_cents bigint,
  primary key(workspace,id),
  foreign key(workspace,payment_id) references bakery.square_financial_sales(workspace,payment_id)
);

create table bakery.manual_money_records (
  workspace uuid not null references public.workspaces,
  id uuid not null,
  actor uuid not null,
  category text not null check (category in ('cash_sale','other_sale','business_expense','ingredient_purchase','packaging_purchase')),
  occurred_on date not null,
  cents bigint not null check(cents>0),
  tax_cents bigint check(tax_cents between 0 and cents),
  memo text not null check(length(trim(memo)) between 1 and 200),
  source_reference text,
  created_at timestamptz not null default clock_timestamp(),
  primary key(workspace,id)
);

alter table bakery.square_financial_sales enable row level security;
alter table bakery.square_financial_refunds enable row level security;
alter table bakery.manual_money_records enable row level security;
revoke all on bakery.square_financial_sales,bakery.square_financial_refunds,bakery.manual_money_records from public,anon,authenticated;
grant select,insert,update on bakery.square_financial_sales,bakery.square_financial_refunds to service_role;
grant select,insert on bakery.manual_money_records to service_role;

create function bakery.capture_financial_sale(d bakery.square_order_details)
returns void language sql set search_path = '' as $$
  insert into bakery.square_financial_sales as s(workspace,payment_id,order_id,charged_at,updated_at,charged_cents,refunded_cents,
    item_subtotal_cents,discount_cents,tax_cents,tip_cents,service_charge_cents,fee_cents)
  select o.workspace,o.payment_id,o.id,
    coalesce((d.details->>'paymentCapturedAt')::timestamptz,(d.details->>'paymentCreatedAt')::timestamptz),
    d.payment_updated_at,o.total,o.refund,
    (d.details->>'subtotalCents')::bigint,(d.details->>'discountCents')::bigint,(d.details->>'taxCents')::bigint,
    (d.details->>'tipCents')::bigint,(d.details->>'serviceChargeCents')::bigint,
    case when jsonb_typeof(d.details->'processingFees')='array'
      then (select sum((fee->>'cents')::bigint) from jsonb_array_elements(d.details->'processingFees') fee) end
  from bakery.orders o where o.workspace=d.workspace and o.id=d.order_id and not o.test and o.payment_id is not null
    and o.status in ('paid','refunded')
  on conflict(workspace,payment_id) do update set charged_at=coalesce(s.charged_at,excluded.charged_at),
    updated_at=excluded.updated_at,refunded_cents=greatest(s.refunded_cents,excluded.refunded_cents),
    item_subtotal_cents=coalesce(excluded.item_subtotal_cents,s.item_subtotal_cents),
    discount_cents=coalesce(excluded.discount_cents,s.discount_cents),tax_cents=coalesce(excluded.tax_cents,s.tax_cents),
    tip_cents=coalesce(excluded.tip_cents,s.tip_cents),service_charge_cents=coalesce(excluded.service_charge_cents,s.service_charge_cents),
    fee_cents=coalesce(excluded.fee_cents,s.fee_cents)
  where s.updated_at<=excluded.updated_at;
$$;

create function bakery.track_financial_sale()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.environment='production' then perform bakery.capture_financial_sale(new); end if;
  return new;
end;
$$;
create trigger track_financial_sale after insert or update on bakery.square_order_details
  for each row execute function bakery.track_financial_sale();

do $$
declare d bakery.square_order_details;
begin
  for d in select * from bakery.square_order_details where environment='production' loop
    perform bakery.capture_financial_sale(d);
  end loop;
end;
$$;

create function public.bakery_square_financial_refunds(p_workspace uuid,p_payment text,p_data jsonb)
returns void language sql set search_path = '' as $$
  insert into bakery.square_financial_refunds as r
    (workspace,id,payment_id,status,created_at,updated_at,refund_cents,fee_adjustment_cents)
  select p_workspace,details->>'id',p_payment,details->>'status',
    (details->>'createdAt')::timestamptz,(details->>'updatedAt')::timestamptz,
    (details->>'amount')::bigint,(details->>'fee')::bigint
  from jsonb_array_elements(p_data) details
  where details->>'payment'=p_payment and exists(select 1 from bakery.square_financial_sales s
    where s.workspace=p_workspace and s.payment_id=p_payment and s.order_id=(details->>'orderId')::uuid)
  on conflict(workspace,id) do update set status=excluded.status,updated_at=excluded.updated_at,
    fee_adjustment_cents=coalesce(excluded.fee_adjustment_cents,r.fee_adjustment_cents)
  where r.payment_id=excluded.payment_id and r.refund_cents=excluded.refund_cents and r.updated_at<=excluded.updated_at;
$$;

create function public.bakery_record_money(p_workspace uuid,p_actor uuid,p_id uuid,p_data jsonb)
returns boolean language plpgsql set search_path = '' as $$
begin
  if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_actor)
    then raise exception 'Workspace access is required' using errcode='42501'; end if;
  insert into bakery.manual_money_records(workspace,id,actor,category,occurred_on,cents,tax_cents,memo,source_reference)
    values(p_workspace,p_id,p_actor,p_data->>'category',(p_data->>'day')::date,(p_data->>'cents')::bigint,
      (p_data->>'taxCents')::bigint,trim(p_data->>'memo'),p_data->>'sourceReference')
    on conflict(workspace,id) do nothing;
  return exists(select 1 from bakery.manual_money_records p where p.workspace=p_workspace and p.id=p_id
    and p.category=p_data->>'category' and p.occurred_on=(p_data->>'day')::date and p.cents=(p_data->>'cents')::bigint
    and p.tax_cents is not distinct from (p_data->>'taxCents')::bigint and p.memo=trim(p_data->>'memo')
    and p.source_reference is not distinct from p_data->>'sourceReference');
end;
$$;

create function public.bakery_finance_summary(p_workspace uuid,p_from date,p_until date)
returns jsonb language sql stable set search_path = '' as $$
  with sales as (
    select * from bakery.square_financial_sales
      where workspace=p_workspace and (charged_at at time zone 'America/New_York')::date between p_from and p_until
  ), refunds as (
    select * from bakery.square_financial_refunds where workspace=p_workspace and status='COMPLETED'
      and (created_at at time zone 'America/New_York')::date between p_from and p_until
  ), manual as (
    select * from bakery.manual_money_records where workspace=p_workspace and occurred_on between p_from and p_until
  ), purchase as (
    select * from bakery.inventory_movements where workspace=p_workspace and kind='receive'
      and (at at time zone 'America/New_York')::date between p_from and p_until
  )
  select jsonb_build_object(
    'square', (select jsonb_build_object('payments',count(*),'collected',coalesce(sum(charged_cents),0),
      'tax',sum(tax_cents),'tips',sum(tip_cents),'discounts',sum(discount_cents),'fees',sum(fee_cents),
      'taxMissing',count(*) filter(where tax_cents is null),'feeMissing',count(*) filter(where fee_cents is null),
      'refundTotalOnPaymentCohort',coalesce(sum(refunded_cents),0)) from sales),
    'refunds',(select jsonb_build_object('count',count(*),'refunded',coalesce(sum(refund_cents),0),
      'feeAdjustments',sum(fee_adjustment_cents)) from refunds),
    'unmatchedRefunds',(select count(*) from bakery.square_financial_sales s where workspace=p_workspace and
      refunded_cents<>(select coalesce(sum(r.refund_cents),0) from bakery.square_financial_refunds r
        where r.workspace=s.workspace and r.payment_id=s.payment_id and r.status='COMPLETED')),
    'undatedPayments',(select count(*) from bakery.square_financial_sales where workspace=p_workspace and charged_at is null),
    'missingPaymentRecords',(select count(*) from bakery.orders o where o.workspace=p_workspace and not o.test
      and o.payment_id is not null and o.status in ('paid','refunded') and not exists(
        select 1 from bakery.square_financial_sales s where s.workspace=o.workspace and s.payment_id=o.payment_id)),
    'manual',coalesce((select jsonb_object_agg(category,amount) from
      (select category,sum(cents) amount from manual group by category) v),'{}'::jsonb),
    'inventoryPurchases',(select jsonb_build_object('total',sum(cost_cents),
      'unpriced',count(*) filter(where cost_cents is null)) from purchase),
    'productSales',coalesce((select jsonb_agg(jsonb_build_object('payment',p.payment_id,'fees',p.fee_cents,'lines',p.lines))
      from (select s.payment_id,s.fee_cents,coalesce(d.details->'lines','[]'::jsonb) as lines
        from sales s join bakery.square_order_details d on d.workspace=s.workspace and d.order_id=s.order_id
        order by s.charged_at,s.payment_id limit 250) p),'[]'::jsonb),
    'productSalesTruncated',(select count(*)>250 from sales),
    'entries',coalesce((select jsonb_agg(to_jsonb(m)-'workspace'-'actor' order by occurred_on desc,id)
      from (select * from manual order by occurred_on desc,id limit 100) m),'[]'::jsonb)
  );
$$;

revoke all on function bakery.capture_financial_sale(bakery.square_order_details),bakery.track_financial_sale(),
  public.bakery_square_financial_refunds(uuid,text,jsonb),public.bakery_record_money(uuid,uuid,uuid,jsonb),
  public.bakery_finance_summary(uuid,date,date) from public,anon,authenticated;
grant execute on function bakery.capture_financial_sale(bakery.square_order_details),bakery.track_financial_sale(),
  public.bakery_square_financial_refunds(uuid,text,jsonb),public.bakery_record_money(uuid,uuid,uuid,jsonb),
  public.bakery_finance_summary(uuid,date,date) to service_role;
