-- Match the existing production protection in fresh and staging databases.
-- Bakery operations remain server-only through the Supabase service role.
alter table bakery.windows enable row level security;
alter table bakery.variants enable row level security;
alter table bakery.slots enable row level security;
alter table bakery.orders enable row level security;
alter table bakery.stock enable row level security;
alter table bakery.events enable row level security;
alter table bakery.outbox enable row level security;
alter table bakery.audit enable row level security;
alter table bakery.reconcile_checkpoints enable row level security;
alter table bakery.pending_subscriptions enable row level security;
alter table bakery.push_devices enable row level security;
