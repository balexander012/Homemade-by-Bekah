create table bakery.square_payouts (
  workspace uuid not null references public.workspaces,
  id text not null,
  location_id text not null,
  status text not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  amount_cents bigint not null,
  entries_complete boolean not null default false,
  primary key(workspace,id)
);
create table bakery.square_payout_entries (
  workspace uuid not null,
  id text not null,
  payout_id text not null,
  kind text not null,
  effective_at timestamptz not null,
  gross_cents bigint not null,
  fee_cents bigint not null,
  net_cents bigint not null,
  payment_id text,
  refund_id text,
  primary key(workspace,id),
  foreign key(workspace,payout_id) references bakery.square_payouts(workspace,id)
);
alter table bakery.square_payouts enable row level security;
alter table bakery.square_payout_entries enable row level security;
revoke all on bakery.square_payouts,bakery.square_payout_entries from public,anon,authenticated;
grant select,insert,update on bakery.square_payouts,bakery.square_payout_entries to service_role;

create function public.bakery_sync_payout(p_workspace uuid,p_data jsonb,p_entries jsonb,p_complete boolean)
returns boolean language plpgsql set search_path = '' as $$
declare changed boolean;
begin
  insert into bakery.square_payouts as p(workspace,id,location_id,status,created_at,updated_at,amount_cents,entries_complete)
    values(p_workspace,p_data->>'id',p_data->>'location',p_data->>'status',
      (p_data->>'createdAt')::timestamptz,(p_data->>'updatedAt')::timestamptz,(p_data->>'amount')::bigint,p_complete)
    on conflict(workspace,id) do update set status=excluded.status,updated_at=excluded.updated_at,
      amount_cents=excluded.amount_cents,entries_complete=case when p.updated_at=excluded.updated_at
        then p.entries_complete or excluded.entries_complete else excluded.entries_complete end
    where p.location_id=excluded.location_id and p.updated_at<=excluded.updated_at;
  changed:=found;
  if not changed then return false; end if;
  insert into bakery.square_payout_entries as e(workspace,id,payout_id,kind,effective_at,gross_cents,fee_cents,net_cents,payment_id,refund_id)
    select p_workspace,entry->>'id',p_data->>'id',entry->>'type',(entry->>'at')::timestamptz,
      (entry->>'gross')::bigint,(entry->>'fee')::bigint,(entry->>'net')::bigint,entry->>'payment',entry->>'refund'
    from jsonb_array_elements(p_entries) entry
    on conflict(workspace,id) do update set kind=excluded.kind,effective_at=excluded.effective_at,
      gross_cents=excluded.gross_cents,fee_cents=excluded.fee_cents,net_cents=excluded.net_cents,
      payment_id=excluded.payment_id,refund_id=excluded.refund_id
    where e.payout_id=excluded.payout_id;
  return true;
end;
$$;

create function public.bakery_finance_payouts(p_workspace uuid,p_from date,p_until date)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc),'[]'::jsonb) from (
    select p.id,p.created_at,p.status,p.amount_cents,p.entries_complete,
      (select sum(e.net_cents) from bakery.square_payout_entries e where e.workspace=p.workspace and e.payout_id=p.id) as entry_total,
      (select count(*) from bakery.square_payout_entries e where e.workspace=p.workspace and e.payout_id=p.id and e.payment_id is not null
        and not exists(select 1 from bakery.square_financial_sales s where s.workspace=p.workspace and s.payment_id=e.payment_id)) as unmatched_entries
    from bakery.square_payouts p where p.workspace=p_workspace
      and (p.created_at at time zone 'America/New_York')::date between p_from and p_until
    order by p.created_at desc,p.id limit 100) q;
$$;
revoke all on function public.bakery_sync_payout(uuid,jsonb,jsonb,boolean),public.bakery_finance_payouts(uuid,date,date)
  from public,anon,authenticated;
grant execute on function public.bakery_sync_payout(uuid,jsonb,jsonb,boolean),public.bakery_finance_payouts(uuid,date,date) to service_role;
