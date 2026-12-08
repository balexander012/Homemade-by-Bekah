create function public.bakery_finance_activity(p_workspace uuid, p_from date, p_until date)
returns jsonb language sql stable set search_path = '' as $$
  with bounds as (
    select p_from::timestamp at time zone 'America/New_York' as starts,
      (p_until + 1)::timestamp at time zone 'America/New_York' as ends
    where p_until - p_from between 0 and 366
  ), activity as (
    select 'sale' as kind, s.payment_id as id, s.charged_at as at, s.charged_cents as cents
    from bakery.square_financial_sales s cross join bounds b
    where s.workspace = p_workspace and s.charged_at >= b.starts and s.charged_at < b.ends
    union all
    select 'refund', r.id, r.created_at, r.refund_cents
    from bakery.square_financial_refunds r cross join bounds b
    where r.workspace = p_workspace and r.status = 'COMPLETED' and r.created_at >= b.starts and r.created_at < b.ends
  ), daily as (
    select (at at time zone 'America/New_York')::date as day,
      coalesce(sum(cents) filter (where kind = 'sale'), 0) as charged,
      coalesce(sum(cents) filter (where kind = 'refund'), 0) as refunded
    from activity group by 1
  ), recent as (
    select kind, id, at, cents from activity order by at desc, kind, id limit 8
  )
  select jsonb_build_object(
    'days', coalesce((select jsonb_agg(to_jsonb(d) order by d.day) from daily d), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(to_jsonb(r) order by r.at desc, r.kind, r.id) from recent r), '[]'::jsonb)
  );
$$;

revoke all on function public.bakery_finance_activity(uuid, date, date) from public, anon, authenticated;
grant execute on function public.bakery_finance_activity(uuid, date, date) to service_role;
