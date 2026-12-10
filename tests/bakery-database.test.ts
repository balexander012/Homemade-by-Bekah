import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { productionSupplies } from "../lib/bakery-production";
import { forecastInventory, type InventorySnapshot } from "../lib/bakery-inventory";
import { blankRecipe, type Recipe } from "../lib/domain";
import { productionPlan, type Dashboard } from "../lib/bakery-orders";
import type { MaterialCosts, OrderMaterialCost } from "../lib/bakery-finance";
import type { ProductionRequirement } from "../lib/bakery-production";

const db = new PGlite();
const workspace = randomUUID();
const actor = randomUUID();
const outsider = randomUUID();
const windowId = randomUUID();
const otherWindow = randomUUID();
const pickup = "2090-12-09T15:00:00.000Z";
const pickup2 = "2090-12-09T16:00:00.000Z";
const orderId = randomUUID();
const request: { buyer: string; email: string; pickup: string; items: Record<string, number> } = { buyer: "Fictional Buyer", email: "buyer@example.test", pickup, items: { cookie: 1 } };
const testedRecipe = { status: "Tested", yieldLow: 12 };

async function invoke<T>(name: string, ...args: unknown[]) {
  const placeholders = args.map((_, index) => "$" + (index + 1)).join(",");
  const result = await db.query<{ result: T }>(`select public.bakery_${name}(${placeholders}) as result`, args);
  return result.rows[0].result;
}

function reserve(id: string, data = request, window = windowId) { return invoke("reserve", workspace, id, window, data); }
function begin(id: string) { return invoke("begin_payment", workspace, id); }
function payment(id: string, paid = { id: "payment-a", status: "paid", amount: 2400, refund: 0, updatedAt: "2090-12-07T21:00:00Z" }, event = "evt1") {
  return invoke("apply_payment", workspace, id, paid, event);
}
function manage(action: string, values: object) { return invoke("manage", workspace, actor, action, values); }

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create table public.workspaces(id uuid primary key);
    create table public.baking_audit(workspace_id uuid,actor uuid,oauth_client text,relation_name text,row_id uuid,action text);
    create table public.workspace_members(workspace_id uuid references public.workspaces, user_id uuid references auth.users, role text not null default 'admin');
    create table public.recipe_versions(id uuid primary key,workspace_id uuid references public.workspaces, document jsonb);
    create table public.recipe_approvals(workspace_id uuid references public.workspaces,version_id uuid references public.recipe_versions);
  `);
  await db.exec(await readFile(new URL("../supabase/migrations/202612070001_bakery_orders.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070002_square_pickup_import.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070003_square_pickup_recipe_mapping.sql", import.meta.url), "utf8"));
  const privacy = await readFile(new URL("../supabase/migrations/202612070004_bakery_private_rls.sql", import.meta.url), "utf8");
  await db.exec(privacy);
  await db.exec(privacy);
  await db.exec(await readFile(new URL("../supabase/migrations/202612070005_square_work_queue.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070006_square_fulfillment_projection.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070007_order_operations.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070008_square_recipe_suggestions.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070009_inventory_ledger.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070010_production_batches.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070011_customer_mail.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070012_marketing_consent.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070013_financial_reporting.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070014_owner_alerts.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070015_structured_checkout.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070016_sms_consent_delivery.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070017_inventory_costing.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070018_square_payouts.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070019_bakery_shopping.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070020_window_email_schedule.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070021_manual_orders.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070022_customer_directory.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070023_shared_pickup_capacity.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070024_square_checkout_binding.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070025_verified_cookie_recipe_mapping.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070026_measured_mini_jar_production.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070028_recipe_component_versions.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070029_order_packaging.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070030_production_dashboard.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070031_actual_material_costs.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070032_sms_send_preflight.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070033_catalog_production_profiles.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070035_chronological_pickup_lists.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202612070036_subscriber_overview.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/20261208154819_finance_activity.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/20261208173900_notebook_purchase_costs.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/20261210034500_notebook_sales_payment_date.sql", import.meta.url), "utf8"));
  await db.query("insert into auth.users values ($1),($2)", [actor, outsider]);
  await db.query("insert into public.workspaces values ($1)", [workspace]);
  await db.query("insert into public.workspace_members values ($1,$2)", [workspace, actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'December pickups',now()-interval '1 day','2090-12-09','open'),($3,$2,'Next pickups',now()-interval '1 day','2090-12-10','draft')", [windowId, workspace, otherWindow]);
  await db.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,'cookie','Chocolate chip box',2400,1),($1,'roll','Rolls',1500,5),($2,'cookie','Chocolate chip box',2400,3)", [windowId, otherWindow]);
  await db.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$3,1),($1,$4,1),($2,$3,2)", [windowId, otherWindow, pickup, pickup2]);
}, 20000);
afterAll(() => db.close());

it("keeps the ledger and worker functions out of anonymous and signed-in client roles", async () => {
  const protection = await db.query<{ protected: number; total: number }>(`
    select count(*) filter (where c.relrowsecurity)::int as protected, count(*)::int as total
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'bakery' and c.relkind = 'r'
  `);
  expect(protection.rows[0]).toEqual({ protected: 51, total: 51 });
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    await expect(invoke("snapshot", workspace)).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("packing_dashboard", workspace)).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("inventory_demand", workspace, true, true, false)).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("review_production", workspace, actor, orderId, 0)).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("costed_production_snapshot", workspace)).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("finance_order_materials", workspace, orderId)).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("record_order_packing", workspace, actor, orderId, "stale", {})).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("prepare_window_sms", workspace, orderId, orderId, false)).rejects.toMatchObject({ code: "42501" });
    await expect(db.query("select order_id from bakery.order_packing")).rejects.toMatchObject({ code: "42501" });
    await expect(invoke("catalog_production_profiles", workspace)).rejects.toMatchObject({ code: "42501" });
    await expect(db.query("select email from bakery.orders")).rejects.toMatchObject({ code: "42501" });
  }
  await db.exec("set role service_role");
  await expect(invoke("availability", workspace)).resolves.toMatchObject({ id: windowId, open: true });
  await expect(invoke("manage", workspace, outsider, "close", { windowId, revision: 0 })).rejects.toMatchObject({ code: "42501" });
  await db.exec("reset role");
});

it("keeps failed, unknown and test payments out of production and reconciles the same paid order once", async () => {
  const failed = randomUUID();
  const testOrder = randomUUID();
  const input = { buyer: request.buyer, email: request.email, pickup: pickup2, amount: 2400, test: false,
    items: [{ id: "cookie", label: "Chocolate chip box", quantity: 1, mapping: null }] };
  await invoke("register_order", workspace, failed, input);
  await payment(failed, { id: "failed-a", status: "failed", amount: 2400, refund: 0, updatedAt: "2090-12-07T21:00:00Z" }, "failed");
  await invoke("register_order", workspace, testOrder, { ...input, test: true });
  await payment(testOrder, { id: "test-a", status: "paid", amount: 2400, refund: 0, updatedAt: "2090-12-07T21:00:00Z" }, "test");
  await expect(invoke("snapshot", workspace)).resolves.toMatchObject({ orders: [] });
  await expect(payment(randomUUID())).resolves.toBe("unlinked");
  await expect(reserve(orderId)).resolves.toMatchObject({ amount: 2400, status: "held" });
  await expect(reserve(orderId)).resolves.toMatchObject({ amount: 2400, status: "held" });
  await expect(reserve(orderId, { ...request, buyer: "Different Buyer" })).rejects.toMatchObject({ code: "23505" });
  await expect(reserve(randomUUID(), { ...request, pickup: pickup2 })).rejects.toThrow("sold out");
  await expect(reserve(randomUUID(), { ...request, items: { roll: 1 } })).rejects.toThrow("Pickup time");
  await expect(begin(orderId)).resolves.toMatchObject({ idempotencyKey: orderId, status: "paying" });
  await expect(begin(orderId)).resolves.toMatchObject({ idempotencyKey: orderId, status: "paying" });
  await expect(payment(orderId, { id: "payment-a", status: "paid", amount: 2399, refund: 0, updatedAt: "2090-12-07T21:00:00Z" })).rejects.toThrow("does not match");
  await expect(payment(orderId)).resolves.toBe("applied");
  await expect(payment(orderId)).resolves.toBe("replayed");
  const data = await invoke<{ orders: object[] }>("snapshot", workspace);
  expect(data.orders).toHaveLength(1);
  expect(data.orders[0]).not.toHaveProperty("email");
  await expect(invoke("pending_jobs", workspace)).resolves.toMatchObject([{ kind: "paid_order", reference: orderId }]);
});

it("retains quantities on a partial refund, tracks a decision, then removes a full refund", async () => {
  const update = { id: "payment-a", status: "paid", amount: 2400, refund: 500, updatedAt: "2090-12-07T22:00:00Z" };
  await payment(orderId, update, "partial");
  await payment(orderId, { ...update, refund: 0, updatedAt: "2090-12-07T20:00:00Z" }, "old");
  await expect(invoke("snapshot", workspace)).resolves.toMatchObject({ orders: [{ status: "paid", refund: 500, cancelled_lines: {} }] });
  await manage("resolve_refund", { orderId, refund: 500, cancelled: { cookie: 0 } });
  await expect(invoke("snapshot", workspace)).resolves.toMatchObject({ orders: [{ status: "paid", refund_reviewed: 500 }] });
  await payment(orderId, { ...update, refund: 2400, updatedAt: "2090-12-07T23:00:00Z" }, "full");
  await expect(invoke("snapshot", workspace)).resolves.toMatchObject({ orders: [{ status: "refunded", refund: 2400 }] });
  await expect(invoke("availability", workspace)).resolves.toMatchObject({ variants: expect.arrayContaining([{ id: "cookie", label: "Chocolate chip box", price: 2400, available: false }]) });
  await manage("resolve_refund", { orderId, refund: 2400, cancelled: { cookie: 1 } });
  await expect(invoke("availability", workspace)).resolves.toMatchObject({ variants: expect.arrayContaining([{ id: "cookie", label: "Chocolate chip box", price: 2400, available: true }]) });
});

it("revalidates cart before payment, expires unpaid holds and leaves next-window inventory alone", async () => {
  const pending = randomUUID();
  await reserve(pending);
  await manage("availability", { windowId, revision: 0, variantId: "cookie", soldOut: true });
  await expect(begin(pending)).rejects.toThrow("no longer available");
  await expect(reserve(randomUUID(), { ...request, pickup: pickup2 })).rejects.toThrow("unavailable");
  await db.query("update bakery.orders set expires_at=now()-interval '1 second' where id=$1", [pending]);
  await expect(reserve(pending)).resolves.toMatchObject({ status: "expired" });
  await manage("close", { windowId, revision: 1 });
  await manage("open", { windowId: otherWindow, revision: 0 });
  await expect(invoke("availability", workspace)).resolves.toMatchObject({ id: otherWindow, variants: [{ id: "cookie", available: true }] });
  await expect(reserve(randomUUID(), request, otherWindow)).resolves.toMatchObject({ status: "held" });
  await expect(invoke("pending_jobs", workspace)).resolves.toMatchObject([{ kind: "paid_order" }]);
  await manage("notify", { windowId: otherWindow, revision: 1 });
  await manage("notify", { windowId: otherWindow, revision: 2 });
  const jobs = await invoke<{ id: string; kind: string; reference: string }[]>("pending_jobs", workspace);
  const broadcast = jobs.filter((job) => job.kind === "orders_open");
  expect(broadcast).toHaveLength(1);
  await manage("close", { windowId: otherWindow, revision: 3 });
  await expect(invoke("availability", workspace)).resolves.toMatchObject({ open: false });
  await expect(invoke("job_step", workspace, broadcast[0].id, "pending", "sending", null)).resolves.toBe(true);
  await expect(invoke("job_step", workspace, broadcast[0].id, "pending", "sending", null)).resolves.toBe(false);
});

it("applies on-hand corrections once and consumes signup confirmations once", async () => {
  await manage("stock", { key: "flour-g", quantity: 600, revision: -1 });
  await manage("stock", { key: "flour-g", quantity: 400, revision: 0 });
  await expect(manage("stock", { key: "flour-g", quantity: 400, revision: 0 })).rejects.toMatchObject({ code: "40001" });
  await expect(invoke("snapshot", workspace)).resolves.toMatchObject({ stock: [{ quantity: 400 }] });
  await expect(invoke("subscription_request", workspace, "buyer@example.test", "email-key", "token-hash")).resolves.toBe(true);
  await expect(invoke("subscription_request", workspace, "buyer@example.test", "email-key", "second-token")).resolves.toBe(false);
  await expect(invoke("subscription_confirm", workspace, "token-hash")).resolves.toBe("buyer@example.test");
  await expect(invoke("subscription_confirm", workspace, "token-hash")).resolves.toBeNull();
});

it("records actual fulfillment cancellation separately and honors a later Square event without restoring pickup", async () => {
  const id = randomUUID();
  await invoke("register_order", workspace, id, { buyer: request.buyer, email: request.email, pickup,
    amount: 2400, test: false, items: [{ id: "cookie", label: "Chocolate chip box", quantity: 1, mapping: null }] });
  await invoke("cancel_fulfillment", workspace, id);
  await invoke("cancel_fulfillment", workspace, id);
  await expect(payment(id, { id: "paid-cancelled", status: "paid", amount: 2400, refund: 0,
    updatedAt: "2090-12-07T21:00:00Z" }, "cancelled-paid-event")).resolves.toBe("applied");
  const data = await invoke<{ orders: { id: string; status: string; cancelled_at: string | null }[] }>("snapshot", workspace);
  expect(data.orders.find((order) => order.id === id)).toMatchObject({ status: "paid", cancelled_at: expect.any(String) });
  const jobs = await invoke<{ reference: string }[]>("pending_jobs", workspace);
  expect(jobs.some((job) => job.reference === id)).toBe(false);
});

it("atomically imports legacy pickups and preserves idempotency and sandbox isolation", async () => {
  const id = randomUUID();
  const payment = { id: "sandbox-linked-payment", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-09T12:00:00Z" };
  const order = { squareOrderId: "sandbox-order", buyer: "Sandbox Buyer", email: null,
    pickup, amount: 1000, test: true, items: [{ id: "line-1", label: "Cookie box", quantity: 1, mapping: null }] };
  await expect(invoke("import_square_pickup", workspace, id, order, payment, "legacy-sandbox")).resolves.toBe("applied");
  await expect(invoke("import_square_pickup", workspace, id, order, payment, "legacy-sandbox")).resolves.toBe("replayed");
  await expect(invoke("import_square_pickup", workspace, id, { ...order, test: false }, payment, "legacy-online")).rejects.toMatchObject({ code: "23505" });
  const { rows } = await db.query("select status,email,test from bakery.orders where id=$1", [id]);
  expect(rows).toEqual([{ status: "paid", email: null, test: true }]);
  const data = await invoke<{ orders: { id: string }[] }>("snapshot", workspace);
  expect(data.orders.some((row) => row.id === id)).toBe(false);
  await expect(invoke("sandbox_pickups", workspace)).resolves.toMatchObject([{ id, status: "paid" }]);
});

it("lets authenticated kitchen members map a paid Square line to approved recipes", async () => {
  const id = randomUUID();
  const version = randomUUID();
  const order = { squareOrderId: "recipe-map-order", buyer: request.buyer, email: null, pickup,
    amount: 1000, test: false, items: [{ id: "line-map", label: "Mixed cookie box", quantity: 1, mapping: null }] };
  const payment = { id: "recipe-map-payment", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-09T12:00:00Z" };
  await invoke("import_square_pickup", workspace, id, order, payment, null);
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$2,$3)", [version, workspace, testedRecipe]);
  const mapping = { parts: [{ versionId: version, units: 6 }], packaging: [{ name: "Box", quantity: 1, unit: "each" }] };
  await expect(invoke("map_pickup_line", workspace, actor, id, "line-map", mapping)).rejects.toMatchObject({ code: "23514" });
  await db.query("insert into public.recipe_approvals values ($1,$2)", [workspace, version]);
  await invoke("map_pickup_line", workspace, actor, id, "line-map", mapping);
  await invoke("import_square_pickup", workspace, id, order, payment, null);
  const snapshot = await invoke<{ orders: { id: string; items: unknown[] }[] }>("snapshot", workspace);
  expect(snapshot.orders.find((entry) => entry.id === id)?.items).toMatchObject([{ mapping }]);
});

it("deduplicates accepted events and keeps a newer Square update through stale lease recovery", async () => {
  const mode = "sandbox";
  const order = "square-queue-order";
  const tag = "square-queue-event";
  const claim = () => invoke<{ reference: string; kind: string; lease: string } | null>("claim_square_work", workspace, mode);
  await expect(invoke("queue_square_work", workspace, mode, "order", order, tag, false)).resolves.toBe("queued");
  await expect(invoke("queue_square_work", workspace, mode, "order", order, tag, false)).resolves.toBe("replayed");
  await expect(invoke("claim_square_work", workspace, "production")).resolves.toBeNull();
  const first = await claim();
  expect(first).toMatchObject({ reference: order, kind: "order" });
  await expect(claim()).resolves.toBeNull();
  await invoke("queue_square_work", workspace, mode, "order", order, tag + "-new", false);
  await db.query("update bakery.square_work set lease_until=now()-interval '1 second' where reference=$1", [order]);
  const replacement = await claim();
  expect(replacement?.lease).not.toBe(first?.lease);
  const finish = (lease: string, outcome: string, reason: string | null) =>
    invoke("finish_square_work", workspace, mode, "order", order, lease, outcome, reason);
  await expect(finish(first!.lease, "done", null)).resolves.toBe(false);
  await expect(finish(replacement!.lease, "retry", "provider_unavailable")).resolves.toBe(true);
  await expect(claim()).resolves.toBeNull();
  await invoke("queue_square_work", workspace, mode, "order", order, tag + "-after-retry", false);
  const last = await claim();
  await invoke("queue_square_work", workspace, mode, "order", order, tag + "-during-lease", false);
  await expect(finish(last!.lease, "done", null)).resolves.toBe(true);
  const pending = await claim();
  expect(pending?.lease).not.toBe(last?.lease);
  await expect(finish(pending!.lease, "done", null)).resolves.toBe(true);
  await expect(claim()).resolves.toBeNull();
});

it("recovers verified cookie quantities on existing pickups and rejects incomplete or untested recipe mappings", async () => {
  const checkout = randomUUID();
  const chocolate = randomUUID();
  const candies = randomUUID();
  const label = "Traditional Cookie Box (6) · 3 × Chocolate Chip, 3 × M&M";
  const line = { id: "scope-box", label, quantity: 2, mapping: null };
  const order = { squareOrderId: "verified-mixed-quantities", buyer: "Fictional Buyer", pickup, amount: 2000, test: false, items: [line] };
  const payment = { id: "verified-mixed-payment", status: "paid", amount: 2000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" };
  const variants = { "chocolate chip": 3, "m&m": 3 };
  const submit = (mapping: object) => invoke("map_pickup_line", workspace, actor, checkout, line.id, mapping);
  const snapshot = async () => (await invoke<{ orders: { id: string; items: unknown[] }[] }>("snapshot", workspace)).orders.find(({ id }) => id === checkout)?.items;
  await invoke("import_square_pickup", workspace, checkout, order, payment, "first-cookie-pickup");
  await expect(snapshot()).resolves.toMatchObject([{ cookieAllocation: {}, mapping: null }]);
  await invoke("import_square_pickup", workspace, checkout, { ...order, items: [
    { ...line, quantity: 3, cookieAllocation: variants },
  ] }, payment, null);
  await expect(snapshot()).resolves.toMatchObject([{ cookieAllocation: {}, quantity: 2 }]);
  await invoke("import_square_pickup", workspace, checkout, { ...order, items: [
    { ...line, cookieAllocation: variants },
  ] }, payment, "first-cookie-pickup");
  await expect(snapshot()).resolves.toMatchObject([{ cookieAllocation: variants, quantity: 2 }]);
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$3,$4),($2,$3,$5)",
    [chocolate, candies, workspace, testedRecipe, { ...testedRecipe, status: "Ready for Testing" }]);
  await db.query("insert into public.recipe_approvals values ($1,$2),($1,$3)", [workspace, chocolate, candies]);
  const box = [{ name: "Six-cookie carton", quantity: 1, unit: "each" }];
  const parts = [{ flavor: "chocolate chip", versionId: chocolate, units: 3 }, { flavor: "m&m", versionId: candies, units: 3 }];
  await expect(submit({ parts: [parts[0]], packaging: box })).rejects.toThrow("Match every ordered cookie flavor");
  await expect(submit({ parts: [{ ...parts[0], units: 4 }, { ...parts[1], units: 2 }], packaging: box }))
    .rejects.toThrow("Match every ordered cookie flavor");
  await expect(submit({ parts, packaging: [{ ...box[0], quantity: 2 }] })).rejects.toThrow("Match every ordered cookie flavor");
  await expect(submit({ parts, packaging: box })).rejects.toThrow("approved tested recipe");
  await db.query("update public.recipe_versions set document=$1 where id=$2", [{ ...testedRecipe, yieldHigh: 14 }, candies]);
  await expect(submit({ parts, packaging: box })).rejects.toThrow("exact yield");
  await db.query("update public.recipe_versions set document=$1 where id=$2", [testedRecipe, candies]);
  const former = { parts: [{ versionId: chocolate, units: 6 }], packaging: box };
  await db.query("update bakery.orders set items=jsonb_set(items,'{0,mapping}',$1) where id=$2", [former, checkout]);
  const demand = async () => (await db.query("select version_id,units_required from bakery.production_requirements where order_id=$1", [checkout])).rows;
  await expect(demand()).resolves.toEqual([]);
  await submit({ parts, packaging: box });
  await expect(submit({ parts, packaging: box })).rejects.toMatchObject({ code: "40001" });
  await expect(demand()).resolves.toEqual(expect.arrayContaining([{ version_id: chocolate, units_required: 6 }, { version_id: candies, units_required: 6 }]));
  await expect(snapshot()).resolves.toMatchObject([{ mapping: { productionApproved: true } }]);
  await db.query("delete from public.recipe_approvals where workspace_id=$1 and version_id=$2", [workspace, candies]);
  await db.query("update bakery.orders set pickup_at=$1 where id=$2", [pickup2, checkout]);
  await expect(demand()).resolves.toContainEqual({ version_id: candies, units_required: 6 });
  const pinned = (await db.query<{ id: string }>("select id from bakery.production_requirements where order_id=$1 and version_id=$2", [checkout, candies])).rows[0];
  await expect(invoke("production_recipe", workspace, pinned.id)).resolves.toEqual(testedRecipe);
  expect((await db.query("select previous_recipe_mapping from bakery.audit where reference=$1", [checkout + "/" + line.id])).rows)
    .toEqual([{ previous_recipe_mapping: former }]);
});

it("applies reschedules and exact cancellations in version order while preserving paid totals and line history", async () => {
  const id = randomUUID();
  const order = {
    squareOrderId: "verified-square-fulfillment", buyer: "Fixture Pickup", email: null, pickup, amount: 1000, test: false,
    items: [{ id: "square-line", label: "Sourdough", quantity: 1, mapping: null }],
  };
  const paid = { id: "verified-square-payment", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" };
  const first = {
    uid: "verified-fulfillment", state: "RESERVED", version: 1, pickup,
    updatedAt: "2090-12-07T21:00:00Z", lines: { "square-line": ["Sourdough", 1] },
  };
  const apply = (projection: typeof first, payment = paid) =>
    invoke("sync_square_pickup", workspace, id, order, payment, null, projection);
  await expect(apply(first)).resolves.toBe("applied");
  const move = { ...first, version: 3, pickup: pickup2, updatedAt: "2090-12-07T22:00:00Z" };
  await expect(apply(move)).resolves.toBe("applied");
  await apply({ ...first, version: 2, state: "CANCELED" });
  const conflict = { ...move, version: 4, lines: { "square-line": ["Different product", 1] } };
  await expect(apply(conflict)).resolves.toBe("order_conflict");
  await expect(apply({ ...move, version: 5, state: "CANCELED", pickup })).resolves.toBe("order_conflict");

  const read = async () => (await db.query(
    "select status,total,refund,cancelled_at,items,square_order_version,pickup_at from bakery.orders where id=$1", [id],
  )).rows[0];
  expect(await read()).toMatchObject({ status: "paid", total: 1000, refund: 0, cancelled_at: null, square_order_version: 3,
    items: order.items, pickup_at: new Date(pickup2) });
  const refunded = { ...paid, refund: 1000, updatedAt: "2090-12-07T23:00:00Z" };
  await apply({ ...move, version: 6 }, refunded);
  expect(await read()).toMatchObject({ status: "refunded", cancelled_at: null });
  await expect(apply({ ...move, version: 7, state: "CANCELED" }, refunded)).resolves.toBe("applied");
  expect(await read()).toMatchObject({ status: "refunded", cancelled_at: new Date(move.updatedAt), square_order_version: 7 });
});

it("separates order history from test data and keeps private contact out of search results", async () => {
  const id = randomUUID();
  const sandboxId = randomUUID();
  const otherWorkspace = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [otherWorkspace]);
  const pickupData = {
    squareOrderId: "history-fixture", buyer: "History Fixture", email: "history@example.test",
    pickup, amount: 1000, test: false, items: [{ id: "history-line", label: "Vanilla shortbread", quantity: 1, mapping: null }],
  };
  const paid = { id: "history-payment", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" };
  const fulfillment = {
    uid: "history-fulfillment", state: "PROPOSED", version: 1, pickup,
    updatedAt: "2090-12-07T21:00:00Z", lines: { "history-line": ["Vanilla shortbread", 1] },
  };
  const details = { placedAt: "2090-12-07T21:00:00Z", phone: "555-0100", taxCents: 0 };
  await invoke("sync_square_pickup", workspace, id, pickupData, paid, null, fulfillment, details);
  await invoke("import_square_pickup", workspace, sandboxId, { ...pickupData, squareOrderId: "sandbox-only", test: true },
    { ...paid, id: "sandbox-history-payment" }, null);
  const history = async (filters: object) => invoke<Record<string, unknown>[]>("order_history", workspace, { view: "all", ...filters });
  const rows = await history({ query: "vanilla", date: "2090-12-07", dateField: "placed" });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id, square_order_id: "history-fixture", kitchen_state: "new" });
  expect(rows[0]).not.toHaveProperty("email");
  await expect(invoke("order_details", otherWorkspace, id)).resolves.toBeNull();
  await expect(invoke("order_details", workspace, sandboxId)).resolves.toBeNull();
  await expect(invoke("order_details", workspace, id))
    .resolves.toMatchObject({ email: "history@example.test", provider: details });
  await expect(invoke("kitchen_order_step", workspace, actor, id, 0, "ready")).resolves.toBe(false);
  await expect(invoke("kitchen_order_step", workspace, actor, id, 0, "preparing")).resolves.toBe(true);
  await expect(invoke("kitchen_order_step", workspace, actor, id, 0, "ready")).resolves.toBe(false);
  await expect(invoke("kitchen_order_step", workspace, actor, id, 1, "ready")).resolves.toBe(true);
  await expect(history({ view: "ready", query: "history-fixture" })).resolves.toMatchObject([{ id, kitchen_revision: 2 }]);
});

it("automatically reuses recipe mappings only for the identical verified selection", async () => {
  const version = randomUUID();
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$2,$3)", [version, workspace, testedRecipe]);
  await db.query("insert into public.recipe_approvals values ($1,$2)", [workspace, version]);
  const mapping = { parts: [{ versionId: version, units: 6 }], packaging: [] };
  async function importOrder(id: string, signature: string, revision = 1) {
    const input = { squareOrderId: id, buyer: "Selection Fixture", email: null,
      pickup, amount: 1000, test: false, items: [{ id: "fixture-mixed-box", label: "Cookie box", quantity: 1, mapping: null }] };
    const payment = { id, status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" };
    const fulfillment = {
      uid: "selection-fixture-pickup", state: "RESERVED", version: revision, pickup,
      updatedAt: "2090-12-07T21:00:00Z", lines: { "fixture-mixed-box": ["Cookie box", 1] },
    };
    const details = { lines: [{ id: "fixture-mixed-box", variationId: "square-variation", selection: { signature } }] };
    return invoke("sync_square_pickup", workspace, id, input, payment, null, fulfillment, details);
  }
  const first = randomUUID();
  const later = randomUUID();
  const different = randomUUID();
  const exact = "a".repeat(64);
  await importOrder(first, exact);
  await invoke("map_pickup_line_reusable", workspace, actor, first, "fixture-mixed-box", mapping);
  await expect(importOrder(later, exact)).resolves.toBe("applied");
  await expect(importOrder(different, "b".repeat(64))).resolves.toBe("applied");
  await expect(importOrder(later, "b".repeat(64), 2)).resolves.toBe("order_conflict");
  await expect(invoke("order_details", workspace, later)).resolves.toMatchObject({ items: [{ mapping }] });
  await expect(invoke("order_details", workspace, different)).resolves.toMatchObject({ items: [{ mapping: null }] });
});


it("applies approved flavor profiles to new and existing paid Square orders, with packaging counted once", async () => {
  const chocolate = randomUUID();
  const vanilla = randomUUID();
  const documents = new Map<string, Recipe>();
  for (const [id, name, grams] of [[chocolate, "Chocolate Dough", 240], [vanilla, "Vanilla Dough", 120]] as const) {
    const flour = randomUUID();
    const recipe = { ...blankRecipe(name), status: "Tested" as const, yieldLow: 12, yieldUnit: "cookies",
      ingredients: [{ id: flour, name: "Profile fixture flour", quantity: grams, unit: "g", preparation: "" }],
      steps: [{ id: randomUUID(), instruction: "Mix the flour", ingredients: [flour], kind: "Work" as const }] };
    documents.set(id, recipe);
    await db.query("insert into public.recipe_versions values ($1,$2,$3)", [id, workspace, recipe]);
  }
  await db.query("insert into public.recipe_approvals values ($1,$2)", [workspace, chocolate]);
  const catalog = { id: "traditional-cookie-box-6", label: "Traditional Cookie Box (6)", size: 6,
    variationId: "verified-catalog-box-6", flavors: { chocolate: "Chocolate Chip", vanilla: "Vanilla" }, active: true, revision: -1 };
  await invoke("edit_checkout_variant", workspace, actor, catalog);

  async function importBox(choc: number, otherFlavor: string, options: { test?: boolean; variationId?: string; modifiers?: [string, number][] } = {}) {
    const id = randomUUID();
    const line = { id: "fixture-profile-box", label: catalog.label, quantity: 2, mapping: null,
      cookieAllocation: { "chocolate chip": choc, [otherFlavor]: 6 - choc } };
    const input = { squareOrderId: id, buyer: "Profile Fixture", email: null, pickup, amount: 2000, test: options.test ?? false, items: [line] };
    const payment = { id, status: "paid", amount: 2000, refund: 0, updatedAt: "2090-12-07T12:00:00Z" };
    const fulfillment = { uid: "fixture-profile-pickup", state: "RESERVED", version: 1, pickup,
      updatedAt: "2090-12-07T12:00:00Z", lines: { [line.id]: [line.label, line.quantity] } };
    const selection = { signature: id.replaceAll("-", "").repeat(2), allocation: Object.entries(line.cookieAllocation),
      modifiers: options.modifiers ?? [] };
    await expect(invoke("sync_square_pickup", workspace, id, input, payment, null, fulfillment,
      { lines: [{ id: line.id, variationId: options.variationId ?? catalog.variationId, selection }] })).resolves.toBe("applied");
    return id;
  }

  const prior = await importBox(3, "vanilla");
  const snapshot = async (id: string) => (await db.query<{ mapping: unknown }>(
    "select items->0->'mapping' as mapping from bakery.orders where id=$1", [id])).rows[0].mapping;
  const packages = [{ name: "Fixture cookie box", quantity: 1, unit: "each" }, { name: "Fixture liner", quantity: 2, unit: "each" }];
  const firstPart = { versionId: chocolate, units: 1, flavor: "chocolate chip" };
  const secondPart = { versionId: vanilla, units: 1, flavor: "vanilla" };
  const save = (parts: object[], revision = -1, user = actor, catalogRevision = 0) => invoke("save_catalog_production",
    workspace, user, { id: catalog.id, catalogRevision, revision, mapping: { parts, packaging: packages } });

  await expect(save([firstPart, secondPart])).rejects.toThrow("approved tested recipe");
  await expect(save([firstPart], -1, outsider)).rejects.toMatchObject({ code: "42501" });
  await expect(save([{ ...firstPart, units: 2 }])).rejects.toThrow("counts as one cookie");
  await save([firstPart]);
  expect(await snapshot(prior)).toBeNull();
  await db.query("insert into public.recipe_approvals values ($1,$2)", [workspace, vanilla]);
  await expect(save([firstPart, secondPart])).rejects.toMatchObject({ code: "40001" });
  await save([firstPart, secondPart], 0);
  expect(await snapshot(prior)).toEqual({ parts: [{ ...firstPart, units: 3 }, { ...secondPart, units: 3 }],
    packaging: packages, productionApproved: true });

  const later = await importBox(4, "vanilla");
  expect(await snapshot(later)).toMatchObject({ parts: [{ ...firstPart, units: 4 }, { ...secondPart, units: 2 }], packaging: packages });
  const required = (await db.query<{ units_required: number; version_id: string }>(
    "select version_id,units_required from bakery.production_requirements where order_id=$1", [later])).rows;
  expect(required).toEqual(expect.arrayContaining([{ version_id: chocolate, units_required: 8 }, { version_id: vanilla, units_required: 4 }]));
  await expect(db.query("select bakery.order_packaging_lines(o)->0 as line from bakery.orders o where id=$1", [later]))
    .resolves.toMatchObject({ rows: [{ line: { quantity: 2, packaging: packages } }] });

  const dashboard = await invoke<Dashboard>("production_dashboard", workspace, false);
  const plan = productionPlan({ ...dashboard, orders: dashboard.orders.filter(({ id }) => id === later) }, {
    versions: [...documents].map(([id, document]) => ({ id, document, recipe_id: id, created_at: pickup })),
    favorites: [], approvals: { [chocolate]: chocolate, [vanilla]: vanilla },
  });
  expect(plan.missing).toEqual([]);
  expect(plan.bakes.map(({ target }) => target).sort()).toEqual([4, 8]);
  const names = plan.shortages.map(({ name, amount, unit }) => [name, amount.toString(), unit]);
  expect(names).toEqual([["Fixture cookie box", "2", "each"], ["Fixture liner", "4", "each"], ["Profile fixture flour", "200", "g"]]);
  for (const [name, , unit] of names) {
    const item = randomUUID();
    await invoke("add_inventory_item", workspace, actor, item, { name, unit, kind: unit === "g" ? "ingredient" : "packaging" });
    await invoke("move_inventory", workspace, actor, item, randomUUID(), 0, { kind: "count", quantity: unit === "g" ? 80 : 0 });
  }
  const inventory = await invoke<InventorySnapshot>("inventory_snapshot", workspace);
  const shopping = forecastInventory(plan.datedDemand, inventory).shopping.map(({ item, amount }) => [item.name, amount.toString()]);
  expect(shopping).toEqual(expect.arrayContaining([["Fixture cookie box", "2"], ["Fixture liner", "4"], ["Profile fixture flour", "120"]]));

  const unknown = await importBox(4, "unverified");
  const different = await importBox(4, "vanilla", { variationId: "different-catalog-id" });
  const modified = await importBox(4, "vanilla", { modifiers: [["new-modifier", 1]] });
  const sandbox = await importBox(4, "vanilla", { test: true });
  for (const id of [unknown, different, modified, sandbox]) expect(await snapshot(id)).toBeNull();

  await invoke("edit_checkout_variant", workspace, actor, { ...catalog, revision: 0, label: "New catalog revision" });
  expect(await snapshot(await importBox(3, "vanilla"))).toBeNull();
  await expect(save([firstPart, secondPart], 1)).rejects.toMatchObject({ code: "40001" });
  await save([firstPart, secondPart], 1, actor, 1);
  await db.query("delete from public.recipe_approvals where workspace_id=$1 and version_id=$2", [workspace, vanilla]);
  expect(await snapshot(await importBox(3, "vanilla"))).toBeNull();
  expect(await snapshot(prior)).toMatchObject({ parts: [{ ...firstPart, units: 3 }, { ...secondPart, units: 3 }] });
});

it("carries stock into the ledger and records purchase and consumption exactly once", async () => {
  const item = randomUUID();
  const unknown = randomUUID();
  const legacyKey = JSON.stringify(["butter", "g"]);
  await db.query("insert into bakery.stock(workspace,key,quantity) values ($1,$2,1200)", [workspace, legacyKey]);
  const fixture = { name: "Butter", unit: "g", kind: "ingredient", legacyKey };
  await invoke("add_inventory_item", workspace, actor, item, fixture);
  await invoke("add_inventory_item", workspace, actor, item, fixture);
  await expect(db.query("update bakery.stock set quantity=0 where workspace=$1 and key=$2", [workspace, legacyKey]))
    .rejects.toThrow("Update this stock count in Inventory");
  await invoke("add_inventory_item", workspace, actor, unknown, { name: "Bag", kind: "packaging", unit: "each" });
  await expect(invoke("move_inventory", workspace, actor, unknown, randomUUID(), 0, { kind: "waste", quantity: 1 }))
    .rejects.toThrow("Count current stock");
  const receipt = randomUUID();
  const data = { kind: "receive", quantity: 500, costCents: 400 };
  await expect(invoke("move_inventory", workspace, actor, item, receipt, 0, data)).resolves.toMatchObject({ quantity: 1700 });
  await expect(invoke("move_inventory", workspace, actor, item, receipt, 0, data)).resolves.toMatchObject({ replay: true, quantity: 1700 });
  await expect(invoke("move_inventory", workspace, actor, item, randomUUID(), 0, { kind: "count", quantity: 10 }))
    .rejects.toMatchObject({ code: "40001" });
  const requirement = randomUUID();
  await db.query("insert into bakery.inventory_allocations(workspace,item_id,requirement,needed_on,reserved) values ($1,$2,$3,'2090-12-09',700)",
    [workspace,item,requirement]);
  const movement = randomUUID();
  const bake = { kind: "bake", quantity: 700, batchId: requirement };
  await expect(invoke("move_inventory", workspace, actor, item, movement, 1, bake)).resolves.toMatchObject({ quantity: 1000 });
  await expect(invoke("move_inventory", workspace, actor, item, movement, 1, bake)).resolves.toMatchObject({ replay: true, quantity: 1000 });
  const result = await invoke<{ items: object[] }>("inventory_snapshot", workspace);
  expect(result.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: item, quantity: 1000, reserved: 0,
    last_purchase: expect.objectContaining({ quantity: 500, costCents: 400 }) }), expect.objectContaining({ id: unknown, quantity: null })]));
});

it("tracks paid demand and cannot deduct stock twice when confirming an order-backed bake", async () => {
  const version = randomUUID();
  const orderId = randomUUID();
  const item = randomUUID();
  const batch = randomUUID();
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$2,$3)", [version, workspace, testedRecipe]);
  await db.query("insert into public.recipe_approvals values ($1,$2)", [workspace, version]);
  await invoke("add_inventory_item", workspace, actor, item, { kind: "ingredient", name: "Batch flour", unit: "g" });
  await invoke("move_inventory", workspace, actor, item, randomUUID(), 0, { kind: "count", quantity: 4000 });
  await invoke("register_order", workspace, orderId, {
    buyer: "Production Fixture", email: "batch@example.test", pickup: pickup2, amount: 1000, test: false,
    items: [{ id: "bread", label: "Bread", quantity: 2, mapping: { parts: [{ versionId: version, units: 4 }], packaging: [] } }],
  });
  const requirements = async () => invoke<{ order_id: string; id: string; units_required: number; revision: number; batches: unknown[] }[]>(
    "production_snapshot", workspace,
  );
  expect((await requirements()).find((row) => row.order_id === orderId)).toBeUndefined();
  await invoke("apply_payment", workspace, orderId,
    { id: "batch-fixture-payment", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" }, null);
  const demand = (await requirements()).find((row) => row.order_id === orderId)!;
  expect(demand.units_required).toBe(8);
  const data = { requirement: demand.id, revision: demand.revision, target: 8, day: "2090-12-08",
    supplies: [{ item, quantity: "3840.000000" }] };
  await invoke("plan_batch", workspace, actor, batch, data);
  await invoke("plan_batch", workspace, actor, batch, data);
  await expect(invoke("plan_batch", workspace, actor, randomUUID(), data)).rejects.toMatchObject({ code: "40001" });
  await expect(invoke("inventory_snapshot", workspace)).resolves.toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id: item, quantity: 4000, reserved: 3840 }),
  ]) });
  await invoke("change_batch", workspace, actor, batch, 0, { action: "start" });
  const usage = { action: "record_usage", usage: { [item]: 3800 } };
  await invoke("change_batch", workspace, actor, batch, 1, usage);
  await invoke("change_batch", workspace, actor, batch, 1, usage);
  const projection = async () => invoke<InventorySnapshot>("inventory_demand", workspace, true, false, false);
  const used = await projection();
  expect(used.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: item, quantity: 200, reserved: 0 })]));
  expect(used.demand?.batchCommitments?.filter((commitment) => commitment.batchId === batch)).toEqual([]);
  expect(used.demand?.orders.find(({ id }) => id === orderId)?.production).toMatchObject([
    { id: demand.id, batches: [{ id: batch, status: "active", target: 8, usage_recorded_at: expect.any(String) }] },
  ]);
  await invoke("change_batch", workspace, actor, batch, 2, { action: "complete", actual: 8, waste: 1 });
  expect((await invoke<ProductionRequirement[]>("costed_production_snapshot", workspace)).find((row) => row.id === demand.id)?.batches)
    .toMatchObject([{ material_cost: { ingredientCents: null, perUsableUnitCents: null, usableUnits: 7, unpricedMovements: 1 } }]);
  const completed = (await requirements()).find((row) => row.id === demand.id);
  expect(completed?.batches).toMatchObject([{ id: batch, status: "complete", actual_yield: 8, yield_waste: 1 }]);
  await expect(invoke("inventory_snapshot", workspace)).resolves.toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id: item, quantity: 200, reserved: 0 }),
  ]) });
  const replacement = randomUUID();
  await invoke("plan_batch", workspace, actor, replacement, { ...data, target: 1, supplies: [] });
  expect((await requirements()).find((row) => row.id === demand.id)?.batches).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: replacement, target: 1, status: "planned" }),
  ]));
  await db.query("update bakery.orders set pickup_at=$1 where workspace=$2 and id=$3", ["2090-12-07T16:00:00Z", workspace, orderId]);
  const changed = (await requirements()).find(({ id }) => id === demand.id)!;
  await expect(invoke("review_production", workspace, actor, demand.id, demand.revision)).rejects.toMatchObject({ code: "40001" });
  await expect(invoke("review_production", workspace, actor, demand.id, changed.revision)).rejects.toThrow("batch dates and quantities");
  await invoke("change_batch", workspace, actor, replacement, 0, { action: "move", day: "2090-12-07" });
  await invoke("review_production", workspace, actor, demand.id, changed.revision);
  expect((await projection()).demand?.orders.find(({ id }) => id === orderId)?.production).toMatchObject([
    { id: demand.id, needs_review: false, batches: expect.arrayContaining([
      expect.objectContaining({ id: batch, status: "complete", actual_yield: 8, yield_waste: 1 }),
      expect.objectContaining({ id: replacement, status: "planned", scheduled_on: "2090-12-07" }),
    ]) },
  ]);
});

it("pauses a planned batch when unexpected extra yield has covered part of its demand", async () => {
  const kitchen = randomUUID();
  const order = randomUUID();
  const version = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen,actor]);
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$2,$3)", [version, kitchen, testedRecipe]);
  await db.query("insert into public.recipe_approvals values ($1,$2)", [kitchen, version]);
  await invoke("register_order", kitchen, order, { buyer: "Yield Fixture", email: "yield@example.test", pickup,
    amount: 1000, test: false, items: [{ id: "rolls", label: "Rolls", quantity: 1,
      mapping: { parts: [{ versionId: version, units: 10 }], packaging: [] } }] });
  await invoke("apply_payment", kitchen, order,
    { id: "yield-fixture-payment", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" }, null);
  const requirement = async () => (await invoke<{ id: string; revision: number; needs_review: boolean }[]>("production_snapshot", kitchen))[0];
  const before = await requirement();
  const plan = (id: string, revision: number, target: number) =>
    invoke("plan_batch", kitchen, actor, id, { requirement: before.id, revision, target, day: "2090-12-08", supplies: [] });
  await plan(first, before.revision, 5);
  await plan(second, before.revision, 5);
  await invoke("change_batch", kitchen, actor, first, 0, { action: "start" });
  await invoke("change_batch", kitchen, actor, first, 1, { action: "complete", actual: 7, waste: 0 });
  const excess = await requirement();
  expect(excess).toMatchObject({ needs_review: true, revision: before.revision + 1 });
  await expect(invoke("change_batch", kitchen, actor, second, 0, { action: "start" })).rejects.toMatchObject({ code: "23514" });
  await expect(invoke("review_production", kitchen, actor, before.id, excess.revision)).rejects.toThrow("batch dates and quantities");
  await invoke("change_batch", kitchen, actor, second, 0, { action: "cancel" });
  const updated = await requirement();
  await plan(randomUUID(), updated.revision, 3);
  expect(updated.needs_review).toBe(false);
});

it("preserves tested shared recipe links and charges actual raw ingredient use once", async () => {
  const kitchen = randomUUID();
  const otherKitchen = randomUUID();
  const master = randomUUID();
  const flavor = randomUUID();
  const item = randomUUID();
  const order = randomUUID();
  const batch = randomUUID();
  const ingredientId = randomUUID();
  const child: Recipe = { ...blankRecipe("Master dough"), status: "Tested", yieldLow: 1, batchWeightGrams: 1006,
    ingredients: [{ id: ingredientId, name: "Shared flour", quantity: 240, unit: "g", preparation: "" }],
    steps: [{ id: randomUUID(), instruction: "Mix.", ingredients: [ingredientId], kind: "Work" }] };
  const parent: Recipe = { ...child, name: "Chocolate chip cookies", yieldLow: 12, batchWeightGrams: undefined,
    ingredients: [{ ...child.ingredients[0], name: "Master dough", quantity: 503, subrecipeVersionId: master }] };
  const add = (id: string, workspaceId: string, document: Recipe) =>
    db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$2,$3)", [id, workspaceId, document]);
  await db.query("insert into public.workspaces values ($1),($2)", [kitchen, otherKitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen, actor]);
  await add(master, kitchen, child);
  await expect(add(flavor, kitchen, parent)).rejects.toMatchObject({ code: "23514" });
  await db.query("insert into public.recipe_approvals values ($1,$2)", [kitchen, master]);
  await expect(add(flavor, otherKitchen, parent)).rejects.toMatchObject({ code: "23514" });
  await add(flavor, kitchen, parent);
  await db.query("insert into public.recipe_approvals values ($1,$2)", [kitchen, flavor]);
  await db.query("delete from public.recipe_approvals where workspace_id=$1 and version_id=$2", [kitchen, master]);
  await add(randomUUID(), kitchen, { ...parent, status: "Draft" });
  await invoke("add_inventory_item", kitchen, actor, item, { name: "Shared flour", unit: "g", kind: "ingredient" });
  await invoke("move_inventory", kitchen, actor, item, randomUUID(), 0, { kind: "count", quantity: 500 });
  await invoke("approve_cost_policy", kitchen, actor);
  await invoke("open_inventory_cost", kitchen, actor, randomUUID(), item, 1, 500, "Shared flour receipt");
  await invoke("register_order", kitchen, order, {
    buyer: "Shared Recipe Fixture", email: "shared@example.test", pickup: pickup2, amount: 1000, test: false,
    items: [{ id: "shared-cookie", label: "Cookies", quantity: 1, mapping: { parts: [{ versionId: flavor, units: 6 }], packaging: [] } }],
  });
  await invoke("apply_payment", kitchen, order,
    { id: "shared-recipe-test", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" }, null);
  const requirement = (await invoke<{ id: string; revision: number; units_required: number }[]>("production_snapshot", kitchen))[0];
  const getBundle = (workspaceId: string) => invoke<{ recipe: Recipe; versions: { id: string; document: Recipe }[] }>(
    "production_recipe_bundle", workspaceId, requirement.id);
  await db.exec("set role anon");
  try {
    await expect(getBundle(kitchen)).rejects.toMatchObject({ code: "42501" });
  } finally {
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  let bundle;
  try {
    await expect(getBundle(otherKitchen)).resolves.toBeNull();
    bundle = await getBundle(kitchen);
  } finally {
    await db.exec("reset role");
  }
  expect(bundle).toEqual({ recipe: JSON.parse(JSON.stringify(parent)), versions: [{ id: master, document: child }] });
  const inventory = await invoke<InventorySnapshot>("inventory_snapshot", kitchen);
  const ingredients = productionSupplies(bundle.recipe, requirement.units_required, inventory,
    new Map(bundle.versions.map(({ id, document }) => [id, document])));
  expect(ingredients).toEqual({ supplies: [{ item, quantity: "60.000000" }], unknownSupplies: [] });
  await invoke("plan_batch", kitchen, actor, batch, { ...ingredients,
    requirement: requirement.id, revision: requirement.revision, target: requirement.units_required, day: "2090-12-08" });
  await expect(invoke("inventory_snapshot", kitchen)).resolves.toMatchObject({ items: [{ id: item, quantity: 500, reserved: 60 }] });
  await invoke("change_batch", kitchen, actor, batch, 0, { action: "start" });
  const usage = { action: "record_usage", usage: { [item]: 59 } };
  await invoke("change_batch", kitchen, actor, batch, 1, usage);
  await invoke("change_batch", kitchen, actor, batch, 1, usage);
  await invoke("change_batch", kitchen, actor, batch, 2, { action: "complete", actual: 6, waste: 0 });
  await expect(invoke("inventory_snapshot", kitchen)).resolves.toMatchObject({ items: [{ id: item, quantity: 441, reserved: 0 }] });
  await expect(invoke("finance_cost_summary", kitchen, "2020-01-01", "2090-12-31"))
    .resolves.toMatchObject({ ingredientUse: 59, unknownMovements: 0 });
});

it("packs a mixed-flavor order once with actual supplies and keeps its cost after an order change", async () => {
  const kitchen = randomUUID();
  const order = randomUUID();
  const choc = randomUUID();
  const candy = randomUUID();
  const cartons = randomUUID();
  const labels = randomUUID();
  const flour = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen,actor]);
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$3,$4),($2,$3,$4)",
    [choc, candy, kitchen, testedRecipe]);
  await db.query("insert into public.recipe_approvals values ($1,$2),($1,$3)", [kitchen, choc, candy]);
  const line = { id: "mixed-for-packing", label: "Traditional Cookie Box (6) · 3 × Chocolate Chip, 3 × M&M", quantity: 2,
    mapping: null, cookieAllocation: { "chocolate chip": 3, "m&m": 3 } };
  const payment = { id: "paid-verified-packing", status: "paid", amount: 2000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" };
  await invoke("import_square_pickup", kitchen, order,
    { squareOrderId: "verified-packing", buyer: "Packing Fixture", pickup, amount: 2000, test: false, items: [line] },
    payment, "packing-event");
  const primary = { name: "Six-cookie carton", quantity: 1, unit: "each" };
  const parts = [{ versionId: choc, units: 3, flavor: "chocolate chip" }, { versionId: candy, units: 3, flavor: "m&m" }];
  await invoke("map_pickup_line", kitchen, actor, order, line.id, { parts, packaging: [primary] });
  const packing = async () => (await invoke<Dashboard>("packing_dashboard", kitchen)).orders.find((row) => row.id === order)?.packing;
  const noAlias = await packing();
  expect(noAlias).toMatchObject({ state: "missing", issues: ["Link Six-cookie carton (each) to a packaging item in Inventory"] });
  await invoke("approve_cost_policy", kitchen, actor);
  for (const [id, kind, name, unit, quantity] of [
    [cartons, "packaging", "Six-cookie carton", "each", 10],
    [labels, "packaging", "Label", "each", 100],
    [flour, "ingredient", "Box flour", "g", 2000],
  ]) {
    await invoke("add_inventory_item", kitchen, actor, id, { kind, name, unit });
    await invoke("move_inventory", kitchen, actor, id, randomUUID(), 0, { kind: "count", quantity });
    await invoke("open_inventory_cost", kitchen, actor, randomUUID(), id, 1, 1000, "Verified packaging receipt");
  }
  await invoke("add_inventory_conversion", kitchen, actor, labels, { name: "Label pair", unit: "pair", factor: 2 });
  const before = await packing();
  expect(before).toMatchObject({ state: "ready", supplies: [{ id: cartons, expected: 2 }] });
  const edit = (supplies: unknown[]) => invoke("set_line_packaging", kitchen, actor, order, line.id, [primary], supplies);
  await expect(edit([{ ...primary, quantity: 2 }])).rejects.toMatchObject({ code: "23514" });
  await edit([primary, { name: "Label pair", quantity: 1, unit: "pair" }]);
  await expect(edit([primary])).rejects.toMatchObject({ code: "40001" });
  const ready = await packing();
  expect(ready).toMatchObject({ state: "ready", supplies: expect.arrayContaining([
    { id: cartons, name: "Six-cookie carton", unit: "each", expected: 2 }, { id: labels, name: "Label", unit: "each", expected: 4 },
  ]) });
  if (ready?.state !== "ready" || before?.state !== "ready") throw new Error("Packing fixture not ready");
  const use = { [cartons]: 2, [labels]: 5 };
  const record = (token: string, usage: Record<string, number>, member = actor) =>
    invoke("record_order_packing", kitchen, member, order, token, usage);
  await expect(record(ready.token, use, outsider)).rejects.toMatchObject({ code: "42501" });
  await expect(record(before.token, use)).rejects.toMatchObject({ code: "40001" });
  await expect(record(ready.token, { ...use, [labels]: 101 })).rejects.toThrow("physical stock negative");
  const movements = () => db.query<{ count: number }>("select count(*)::int as count from bakery.inventory_movements where workspace=$1 and kind='pack'", [kitchen]);
  expect((await movements()).rows[0].count).toBe(0);
  await db.exec("set role service_role");
  try {
    await record(ready.token, use);
    await record(ready.token, use);
    await expect(record(ready.token, { ...use, [labels]: 6 })).rejects.toMatchObject({ code: "40001" });
    await expect(invoke("packing_order_details", workspace, order)).resolves.toBeNull();
    await expect(invoke("packing_order_details", kitchen, order)).resolves.toMatchObject({
      packing: { state: "packed", costCents: 250, supplies: expect.arrayContaining([
        expect.objectContaining({ id: labels, expected: 4, used: 5 }),
      ]) },
    });
  } finally {
    await db.exec("reset role");
  }
  expect((await movements()).rows[0].count).toBe(2);
  await expect(invoke("inventory_snapshot", kitchen)).resolves.toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id: cartons, quantity: 8 }), expect.objectContaining({ id: labels, quantity: 95 }),
  ]) });
  await expect(invoke("finance_cost_summary", kitchen, "2020-01-01", "2090-12-31"))
    .resolves.toMatchObject({ packagingUse: 250, unknownMovements: 0 });
  const materialCost = () => invoke<OrderMaterialCost>("finance_order_materials", kitchen, order);
  await expect(materialCost()).resolves.toMatchObject({ knownPackagingCents: 250, packagingCents: 250,
    ingredientsCents: null, materialsCents: null, issues: ["Match finished yield to quantities required"] });
  const requirements = await invoke<ProductionRequirement[]>("production_snapshot", kitchen);
  expect(requirements).toHaveLength(2);
  for (const row of requirements) {
    const id = randomUUID();
    await invoke("plan_batch", kitchen, actor, id, {
      requirement: row.id, revision: row.revision, target: 6, day: "2090-12-08", supplies: [{ item: flour, quantity: "60.000000" }],
    });
    await invoke("change_batch", kitchen, actor, id, 0, { action: "start" });
    await invoke("change_batch", kitchen, actor, id, 1, { action: "record_usage", usage: { [flour]: 59 } });
    await invoke("change_batch", kitchen, actor, id, 2, { action: "complete", actual: 7, waste: 1 });
  }
  await expect(materialCost()).resolves.toMatchObject({ ingredientsCents: 59, packagingCents: 250, materialsCents: 309, issues: [],
    lines: [{ id: line.id, units: 2, ingredientsCents: 59 }] });
  const materialPeriod = () => invoke<MaterialCosts>("finance_materials", kitchen, "2020-01-01", "2090-12-31");
  await expect(materialPeriod()).resolves.toMatchObject({ orders: [{ id: order, cost: { materialsCents: 309 } }],
    batches: [{ cost: { ingredientCents: 30, perUsableUnitCents: 4.9167, usableUnits: 6 } },
      { cost: { ingredientCents: 30, perUsableUnitCents: 4.9167, usableUnits: 6 } }] });
  await expect(invoke("finance_order_materials", workspace, order)).resolves.toBeNull();
  await invoke("move_inventory", kitchen, actor, flour, randomUUID(), 3, { kind: "receive", quantity: 1000, costCents: 2000 });
  await expect(materialCost()).resolves.toMatchObject({ ingredientsCents: 59, materialsCents: 309 });
  await invoke("apply_payment", kitchen, order, { ...payment, refund: 1000, updatedAt: "2090-12-07T22:00:00Z" }, null);
  await expect(packing()).resolves.toMatchObject({ state: "review", costCents: 250 });
  await expect(materialCost()).resolves.toMatchObject({ knownIngredientCents: 59, knownPackagingCents: 250, materialsCents: null });
  await invoke("manage", kitchen, actor, "resolve_refund", { orderId: order, refund: 1000, cancelled: { [line.id]: 1 } });
  await expect(packing()).resolves.toMatchObject({ state: "review", costCents: 250 });
  expect((await movements()).rows[0].count).toBe(2);
});

it("freezes customer mail before sending and reconciles a verified event that arrives before the send response", async () => {
  const kitchen = randomUUID();
  const order = randomUUID();
  const provider = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await invoke("register_order", kitchen, order, {
    buyer: "Customer Mail Fixture", email: "mail-fixture@example.test",
    pickup: "2090-12-08T16:00:00Z", amount: 1200, test: false,
    items: [{ id: "loaf", label: "Bread", quantity: 1, mapping: null }],
  });
  const claim = () => invoke<{ id: string; lease: string; kind: string } | null>("claim_customer_mail", kitchen, "2020-01-01T00:00:00Z", false);
  await expect(claim()).resolves.toBeNull();
  await invoke("apply_payment", kitchen, order, {
    id: "mail-fixture-payment", status: "paid", amount: 1200, refund: 0, updatedAt: "2090-12-07T22:00:00Z",
  }, null);
  const event = await claim();
  expect(event).toMatchObject({ kind: "confirmation" });
  await expect(claim()).resolves.toBeNull();
  const payload = { from: "approved@example.test", html: "approved content" };
  const prepare = (candidate: object) => invoke("prepare_customer_mail", kitchen, event!.id, event!.lease, candidate);
  await expect(prepare(payload)).resolves.toEqual(payload);
  await expect(prepare({ ...payload, html: "different result" })).resolves.toEqual(payload);
  await expect(invoke("record_resend_receipt", kitchen, "mail-fixture-event", provider, "delivered", "2090-12-07T22:01:00Z"))
    .resolves.toBe(true);
  await expect(invoke("finish_customer_mail", kitchen, event!.id, event!.lease, "accepted", provider, null)).resolves.toBe(true);
  const read = async () => (await db.query("select status from bakery.customer_mail where workspace=$1 and id=$2", [kitchen,event!.id])).rows[0];
  expect(await read()).toEqual({ status: "delivered" });
  await expect(invoke("record_resend_receipt", kitchen, "mail-fixture-event", provider, "delivered", "2090-12-07T22:01:00Z"))
    .resolves.toBe(false);
  await invoke("record_resend_receipt", kitchen, "mail-fixture-complaint", provider, "suppressed", "2090-12-07T22:02:00Z");
  await invoke("record_resend_receipt", kitchen, "mail-fixture-delayed", provider, "delivered", "2090-12-07T22:01:01Z");
  expect(await read()).toEqual({ status: "suppressed" });
});

it("records marketing confirmation durably and suppresses enrollment after an authoritative opt-out", async () => {
  const kitchen = randomUUID();
  const email = "consent-fixture@example.test";
  const nonce = randomUUID();
  const hash = "a".repeat(64);
  const origin = "https://preview.example.test";
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  const claim = () => invoke<{ id: string; lease: string; kind: string } | null>("claim_marketing_consent", kitchen);
  await expect(invoke("request_marketing_consent", kitchen, email, nonce, hash, origin)).resolves.toBe(true);
  await expect(invoke("request_marketing_consent", kitchen, email, randomUUID(), "b".repeat(64), origin)).resolves.toBe(false);
  const verification = await claim();
  expect(verification).toMatchObject({ kind: "verify" });
  await expect(invoke("finish_marketing_consent", kitchen, verification!.id, verification!.lease, "done")).resolves.toBe(true);
  await expect(invoke("confirm_marketing_consent", kitchen, hash, origin)).resolves.toBe(true);
  await expect(invoke("confirm_marketing_consent", kitchen, hash, origin)).resolves.toBe(true);
  await expect(invoke("record_marketing_opt_out", kitchen, email, "unsub-fixture", "2090-12-07T22:00:00Z")).resolves.toBe(true);
  await expect(claim()).resolves.toBeNull();
  await expect(invoke("request_marketing_consent", kitchen, email, randomUUID(), "c".repeat(64), origin)).resolves.toBe(false);
  const history = await db.query("select event from bakery.marketing_consent_events where workspace=$1 order by id", [kitchen]);
  expect(history.rows).toEqual([{ event: "confirm" }, { event: "request" }, { event: "provider_opt_out" }]);
});

it("reports Square totals and actual fees once, with refunds and purchase spending separate", async () => {
  const kitchen = randomUUID();
  const order = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen, actor]);
  const input = { squareOrderId: "finance-fixture-order", buyer: "Fictional Buyer", email: null, pickup,
    amount: 1200, test: false, items: [{ id: "two-loaves", label: "Bread", quantity: 2, mapping: null }] };
  const paid = { id: "finance-fixture-payment", status: "paid", amount: 1200, refund: 100, updatedAt: "2090-12-08T13:00:00Z" };
  const fulfillment = {
    uid: "finance-fixture-pickup", state: "PROPOSED", version: 1, pickup,
    updatedAt: "2090-12-08T12:00:00Z", lines: { "two-loaves": ["Bread", 2] },
  };
  const details = {
    paymentCreatedAt: "2090-12-08T12:00:00Z", taxCents: 100, tipCents: 50, discountCents: 0, subtotalCents: 1050,
    processingFees: [{ cents: 43 }], lines: [{ id: "two-loaves", name: "Bread", quantity: 2, grossCents: 1050 }],
  };
  await invoke("sync_square_pickup", kitchen, order, input, paid, null, fulfillment, details);
  await invoke("sync_square_pickup", kitchen, order, input, paid, null, fulfillment, details);
  const refund = { id: "finance-fixture-refund", payment: paid.id, orderId: order, status: "COMPLETED",
    createdAt: "2090-12-08T13:00:00Z", updatedAt: "2090-12-08T13:12:00Z", amount: 100, fee: -3 };
  await invoke("square_financial_refunds", kitchen, paid.id, [refund]);
  await invoke("square_financial_refunds", kitchen, paid.id, [refund]);
  const cash = { category: "cash_sale", day: "2090-12-08", cents: 500, taxCents: 25, memo: "Recorded cash sale" };
  const record = randomUUID();
  await expect(invoke("record_money", kitchen, actor, record, cash)).resolves.toBe(true);
  await expect(invoke("record_money", kitchen, actor, record, cash)).resolves.toBe(true);
  await expect(invoke("record_money", kitchen, actor, record, { ...cash, cents: 600 })).resolves.toBe(false);
  await expect(invoke("finance_summary", kitchen, "2090-12-08", "2090-12-08")).resolves.toMatchObject({
    square: { payments: 1, collected: 1200, tax: 100, tips: 50, fees: 43, refundTotalOnPaymentCohort: 100 },
    refunds: { count: 1, refunded: 100, feeAdjustments: -3 }, manual: { cash_sale: 500 },
    unmatchedRefunds: 0, missingPaymentRecords: 0, inventoryPurchases: { total: null, unpriced: 0 },
  });
  const day = "2090-12-08";
  await expect(invoke("finance_activity", kitchen, day, day)).resolves.toMatchObject({
    days: [{ day, charged: 1200, refunded: 100 }],
    recent: [{ kind: "refund", cents: 100 }, { kind: "sale", cents: 1200 }],
  });
  await expect(invoke("finance_activity", kitchen, "2090-12-07", "2090-12-07"))
    .resolves.toEqual({ days: [], recent: [] });
  await expect(invoke("finance_activity", randomUUID(), day, day)).resolves.toEqual({ days: [], recent: [] });
  const privilege = await db.query(`select has_function_privilege('authenticated',
    'public.bakery_finance_activity(uuid,date,date)', 'execute') as accessible`);
  expect(privilege.rows).toEqual([{ accessible: false }]);
});

it("claims one new-order alert per authorized owner and isolates device deliveries", async () => {
  const kitchen = randomUUID();
  const order = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2),($1,$3)", [kitchen,actor,outsider]);
  await invoke("push_device", kitchen, actor, { endpoint: "https://web.push.apple.com/fixture-owner-one" }, false);
  await invoke("push_device", kitchen, outsider, { endpoint: "https://web.push.apple.com/fixture-owner-two" }, false);
  const orderData = { buyer: "Private buyer", email: "private-fixture@example.test", pickup, amount: 1000,
    test: false, items: [{ id: "bread", label: "Bread", quantity: 1, mapping: null }] };
  await invoke("register_order", kitchen, order, orderData);
  await invoke("apply_payment", kitchen, order,
    { id: "owner-alert-payment", status: "paid", amount: 1000, refund: 0, updatedAt: "2090-12-07T21:00:00Z" }, null);
  const claim = (owners: string[]) => invoke<{ id: string; lease: string; actor: string; order: string; devices: object[] } | null>(
    "claim_owner_alert", kitchen, owners, "2020-01-01T00:00:00Z",
  );
  const first = await claim([actor]);
  expect(first).toMatchObject({ actor, order, devices: [{ endpoint: "https://web.push.apple.com/fixture-owner-one" }] });
  await expect(claim([actor])).resolves.toBeNull();
  const second = await claim([outsider]);
  expect(second).toMatchObject({ actor: outsider, order, devices: [{ endpoint: "https://web.push.apple.com/fixture-owner-two" }] });
  await expect(invoke("finish_owner_alert", kitchen, first!.id, first!.lease, "push_accepted", null,
    [{ hash: "test-device", status: "accepted" }])).resolves.toBe(true);
  await expect(invoke("finish_owner_alert", kitchen, first!.id, first!.lease, "email_accepted", null, [])).resolves.toBe(false);
  await invoke("owner_alert_preferences", kitchen, actor, []);
  await invoke("cancel_fulfillment", kitchen, order);
  await expect(claim([actor])).resolves.toBeNull();
});

it("validates each mixed box selection and counts stable variant capacity across distinct checkout lines", async () => {
  const kitchen = randomUUID();
  const salesWindow = randomUUID();
  const first = randomUUID();
  const later = randomUUID();
  const variant = "fixture-box";
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen, actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Test boxes',now()-interval '1 day','2090-12-09','open')", [salesWindow,kitchen]);
  await db.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,$2,'Six cookies',2400,2)", [salesWindow,variant]);
  await db.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,10)", [salesWindow,pickup]);
  await invoke("edit_checkout_variant", kitchen, actor, {
    id: variant, label: "Six cookies", variationId: "square-six", size: 6,
    flavors: { chocolate: "Chocolate", espresso: "Espresso" }, active: true, revision: -1,
  });
  const choice = { variantId: variant, catalogRevision: 0, quantity: 1 };
  const details = { buyer: "Fixture", email: "mixed@example.test", pickup, items: { [variant]: 2 },
    selections: [{ ...choice, flavors: { chocolate: 4, espresso: 2 } }, { ...choice, flavors: { chocolate: 6 } }],
  };
  await expect(invoke("reserve_structured", kitchen, first, salesWindow, {
    ...details, selections: [{ ...choice, flavors: { chocolate: 4 } }, details.selections[1]],
  })).rejects.toThrow("exact quantity of flavors");
  const quote = await invoke<{ amount: number; quotedItems: { id: string; label: string }[] }>("reserve_structured", kitchen, first, salesWindow, details);
  expect(quote).toMatchObject({ amount: 4800,
    quotedItems: [{ label: "Six cookies · 4 × Chocolate, 2 × Espresso" }, { label: "Six cookies · 6 × Chocolate" }] });
  expect(quote.quotedItems[0].id).not.toBe(quote.quotedItems[1].id);
  await expect(invoke("reserve_structured", kitchen, first, salesWindow, details)).resolves.toEqual(quote);
  await expect(invoke("reserve_structured", kitchen, later, salesWindow, details)).rejects.toThrow("Item is sold out");
  await expect(invoke("availability", kitchen)).resolves.toMatchObject({ variants: [{ id: variant, available: false }] });
});

it("retains the jar flavor across checkout channels and stores the confirmed pack count and measured yield", async () => {
  const version = randomUUID();
  const legacy = randomUUID();
  const salesWindow = randomUUID();
  const catalogId = "mini-cookie-jars";
  const line = { id: "mini-jar", label: "16 oz Mini Cookie Jars · Flavor: M&M", quantity: 3, mapping: null };
  const order = { squareOrderId: "legacy-verified-jar", buyer: "Fixture", amount: 3000, pickup, test: false, items: [line] };
  const payment = { id: "legacy-verified-jar-payment", status: "paid", amount: 3000, refund: 0, updatedAt: "2090-12-07T12:00:00Z" };
  const mapping = { parts: [{ versionId: version, units: 15, flavor: "m&m" }],
    packaging: [{ name: "16 oz mason jar", quantity: 1, unit: "each" }] };
  const measured = { status: "Tested", yieldLow: 33, yieldHigh: 34, doughYield: { batchGrams: 300, portionGrams: 9 } };
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$2,$3)", [version, workspace,
    { ...measured, doughYield: { batchGrams: 4, portionGrams: 9 } }]);
  await db.query("insert into public.recipe_approvals values ($1,$2)", [workspace, version]);
  const map = (data: object) => invoke("map_pickup_line", workspace, actor, legacy, line.id, data);
  await invoke("import_square_pickup", workspace, legacy, order, payment, null);
  await expect(map(mapping)).rejects.toThrow("Confirm the ordered flavor");
  await invoke("import_square_pickup", workspace, legacy, { ...order, items: [{ ...line, miniJarFlavor: "m&m" }] }, payment, null);
  await expect(map({ ...mapping, parts: [{ ...mapping.parts[0], flavor: "chocolate chip" }] })).rejects.toThrow("Confirm the ordered flavor");
  await expect(map({ ...mapping, parts: [{ ...mapping.parts[0], units: 0 }] })).rejects.toThrow("Confirm the ordered flavor");
  await expect(map({ ...mapping, packaging: [{ ...mapping.packaging[0], quantity: 3 }] })).rejects.toThrow("Confirm the ordered flavor");
  await expect(map(mapping)).rejects.toThrow("exact yield");
  await db.query("update public.recipe_versions set document=$1 where id=$2", [measured, version]);
  await map(mapping);
  const status = await invoke<{ orders: { id: string; items: unknown[] }[] }>("snapshot", workspace);
  expect(status.orders.find(({ id }) => id === legacy)?.items).toMatchObject([{ miniJarFlavor: "m&m", mapping }]);
  const requirement = (await db.query<{ id: string; units_required: number }>(
    "select id,units_required from bakery.production_requirements where order_id=$1", [legacy])).rows[0];
  expect(requirement.units_required).toBe(45);
  await expect(invoke("production_recipe", workspace, requirement.id)).resolves.toEqual(measured);
  await invoke("plan_batch", workspace, actor, randomUUID(), { requirement: requirement.id, revision: 0, target: 45, day: "2090-12-08" });

  const kitchen = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen, actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Mini jars',now()-interval '1 day','2090-12-09','open')", [salesWindow,kitchen]);
  await db.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,$2,'Mini jar',1000,3)", [salesWindow,catalogId]);
  await db.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1)", [salesWindow,pickup]);
  await invoke("edit_checkout_variant", kitchen, actor, { id: catalogId, label: "Mini jars", variationId: "square-minis",
    size: 1, flavors: { "m-and-m": "M&M" }, active: true, revision: -1 });
  await expect(invoke("reserve_structured", kitchen, randomUUID(), salesWindow, { buyer: "Fixture", email: "minis@example.test",
    pickup, items: { [catalogId]: 3 }, selections: [{ variantId: catalogId, catalogRevision: 0, quantity: 3, flavors: { "m-and-m": 1 } }],
  })).resolves.toMatchObject({ amount: 3000, quotedItems: [{ providerNote: "Flavor: M&M", miniJarFlavor: "m&m", quantity: 3 }] });
});

it("keeps SMS separate from email and stops scheduled texts after a verified STOP", async () => {
  const kitchen = randomUUID();
  const salesWindow = randomUUID();
  const first = "+12025550101";
  const optedOut = "+12025550102";
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen,actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Text fixture',now()-interval '1 hour',now()+interval '1 day','open')", [salesWindow,kitchen]);
  await expect(invoke("apply_sms_keyword", kitchen, first, "fixture-start-without-form", "START")).resolves.toBe(false);
  for (const customer of [first,optedOut]) {
    await invoke("request_sms_consent", kitchen, customer, "https://bakery.example.test", "sms fixture version");
    await expect(invoke("apply_sms_keyword", kitchen, customer, "sms-start-" + customer, "START")).resolves.toBe(true);
  }
  const scheduled = new Date(Date.now() - 500).toISOString();
  await expect(invoke("schedule_window_sms", kitchen, actor, salesWindow, "open", scheduled)).resolves.toBe(2);
  await expect(invoke("schedule_window_sms", kitchen, actor, salesWindow, "open", scheduled)).resolves.toBe(0);
  await expect(invoke("apply_sms_keyword", kitchen, optedOut, "sms-stop-fixture", "STOP")).resolves.toBe(true);
  const next = await invoke<{ id: string; lease: string; phone: string }>("claim_window_sms", kitchen);
  expect(next.phone).toBe(first);
  await expect(invoke("claim_window_sms", kitchen)).resolves.toBeNull();
  await expect(invoke("prepare_window_sms", kitchen, next.id, next.lease, false)).resolves.toBe(true);
  await expect(invoke("prepare_window_sms", kitchen, next.id, next.lease, true)).resolves.toBe(false);
  await expect(invoke("prepare_window_sms", kitchen, next.id, next.lease, false)).resolves.toBe(false);
  await expect(invoke("claim_window_sms", kitchen)).resolves.toBeNull();
  await db.query("update bakery.sms_jobs set send_after=clock_timestamp()-interval '1 second' where id=$1", [next.id]);
  const retry = await invoke<{ id: string; lease: string; phone: string }>("claim_window_sms", kitchen);
  expect(retry).toMatchObject({ id: next.id, phone: first });
  expect(retry.lease).not.toBe(next.lease);
  await expect(invoke("prepare_window_sms", kitchen, retry.id, retry.lease, false)).resolves.toBe(true);
  await expect(invoke("record_sms_receipt", kitchen, next.id, "sms-provider-fixture", "delivered")).resolves.toBe(true);
  await expect(invoke("finish_window_sms", kitchen, retry.id, retry.lease, "accepted", "sms-provider-fixture")).resolves.toBe(false);
  await expect(invoke("schedule_window_sms", kitchen, actor, salesWindow, "closing", scheduled)).resolves.toBe(1);
  const closing = await invoke<{ id: string; lease: string }>("claim_window_sms", kitchen);
  await expect(invoke("apply_sms_keyword", kitchen, first, "sms-stop-after-claim", "STOP")).resolves.toBe(true);
  await expect(invoke("prepare_window_sms", kitchen, closing.id, closing.lease, false)).resolves.toBe(false);
  const job = await db.query("select status from bakery.sms_jobs where id=$1", [closing.id]);
  expect(job.rows[0]).toEqual({ status: "canceled" });
  const emailConsent = await db.query("select count(*)::int from bakery.marketing_contacts where workspace=$1", [kitchen]);
  expect(emailConsent.rows[0]).toEqual({ count: 0 });
});

it("snapshots approved moving-average consumption cost before later purchase prices change", async () => {
  const kitchen = randomUUID();
  const item = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen,actor]);
  await invoke("add_inventory_item", kitchen, actor, item, { name: "Costed flour", unit: "g", kind: "ingredient" });
  await invoke("move_inventory", kitchen, actor, item, randomUUID(), 0, { kind: "count", quantity: 500 });
  await expect(invoke("open_inventory_cost", kitchen, actor, randomUUID(), item, 1, 400, "Opening receipt"))
    .rejects.toThrow("Approve the inventory costing method");
  await invoke("approve_cost_policy", kitchen, actor);
  await expect(invoke("open_inventory_cost", kitchen, actor, randomUUID(), item, 1, 400, "Opening receipt")).resolves.toBe(true);
  await invoke("move_inventory", kitchen, actor, item, randomUUID(), 1, { kind: "receive", quantity: 500, costCents: 600 });
  await invoke("move_inventory", kitchen, actor, item, randomUUID(), 2, { kind: "bake", quantity: 300, batchId: randomUUID() });
  await invoke("move_inventory", kitchen, actor, item, randomUUID(), 3, { kind: "receive", quantity: 700, costCents: 1400 });
  await expect(invoke("finance_cost_summary", kitchen, "2020-01-01", "2090-12-31")).resolves.toMatchObject({
    method: "moving_weighted_average", ingredientUse: 300, unknownMovements: 0,
  });
});

it("preserves grocery decisions and puts a receipt into physical stock exactly once", async () => {
  const kitchen = randomUUID();
  const item = randomUUID();
  const shoppingId = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen,actor]);
  await invoke("add_inventory_item", kitchen, actor, item, { name: "Unsalted butter", kind: "ingredient", unit: "g" });
  await invoke("move_inventory", kitchen, actor, item, randomUUID(), 0, { kind: "count", quantity: 100 });
  const suggestion = { item, suggested: true, label: "Unsalted butter", neededOn: "2090-12-08", quantity: 500, packs: 1 };
  await invoke("save_shopping_item", kitchen, actor, shoppingId, suggestion);
  await invoke("update_shopping_item", kitchen, actor, shoppingId, 0, { state: "purchased", expectedOn: "2090-12-07", bought: 500, costCents: 550 });
  await invoke("save_shopping_item", kitchen, actor, randomUUID(), { ...suggestion, quantity: 1000, packs: 2 });
  await expect(invoke("shopping_items", kitchen)).resolves.toMatchObject([{ state: "purchased", quantity: 500 }]);
  await expect(invoke("inventory_snapshot", kitchen)).resolves.toMatchObject({ items: [{ quantity: 100 }] });
  const receipt = { state: "received", received: 500, costCents: 550, receipt: "Receipt fixture" };
  await invoke("update_shopping_item", kitchen, actor, shoppingId, 1, receipt);
  await invoke("update_shopping_item", kitchen, actor, shoppingId, 1, receipt);
  await expect(invoke("inventory_snapshot", kitchen)).resolves.toMatchObject({ items: [{ quantity: 600 }] });
  await expect(invoke("shopping_items", kitchen)).resolves.toMatchObject([{ state: "received", received_quantity: 500 }]);
});

it("deduplicates deposits and measures entry reconciliation without mixing deposits into sale totals", async () => {
  const kitchen = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  const payout = { id: "payout-fixture", location: "bakery-location", status: "PAID", amount: 850,
    createdAt: "2090-12-08T16:00:00Z", updatedAt: "2090-12-08T16:00:00Z" };
  const entries = [{ id: "payout-charge", type: "CHARGE", gross: 1000, fee: 150, net: 850,
    at: "2090-12-08T16:00:00Z", payment: "unknown-provider-payment" }];
  await expect(invoke("sync_payout", kitchen, payout, entries, true)).resolves.toBe(true);
  await expect(invoke("sync_payout", kitchen, payout, entries, true)).resolves.toBe(true);
  await expect(invoke("finance_payouts", kitchen, "2090-12-08", "2090-12-08")).resolves.toMatchObject([
    { amount_cents: 850, entry_total: 850, entries_complete: true, unmatched_entries: 1 },
  ]);
  await expect(invoke("finance_summary", kitchen, "2090-12-08", "2090-12-08"))
    .resolves.toMatchObject({ square: { collected: 0 } });
});

it("delays a scheduled closing email and prevents a checkout window from scheduling two identical broadcasts", async () => {
  const kitchen = randomUUID();
  const salesWindow = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen,actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Closing email',now()-interval '1 hour',now()+interval '1 day','open')", [salesWindow,kitchen]);
  const when = new Date(Date.now() + 180000).toISOString();
  await expect(invoke("schedule_window_email", kitchen, actor, salesWindow, "orders_closing", when)).resolves.toBe(true);
  await expect(invoke("schedule_window_email", kitchen, actor, salesWindow, "orders_closing", when)).resolves.toBe(true);
  await expect(invoke("scheduled_window_email", kitchen)).resolves.toMatchObject([{ window: salesWindow, kind: "orders_closing", state: "pending" }]);
  await expect(invoke("pending_jobs", kitchen, false, true)).resolves.toEqual([]);
});

it("keeps manual order confirmation distinct from payment and feeds exact recipe demand", async () => {
  const id = randomUUID();
  const version = randomUUID();
  const placedAt = new Date(Date.now() - 3_600_000).toISOString();
  const data = {
    buyer: "Fictional Message Order", channel: "text", placedAt, pickup,
    phone: "+15550100100", note: "Fixture private note", instructions: "Fictional pickup instructions",
    items: [{ label: "Traditional chocolate chip box", quantity: 2, unitCents: 1000 }],
    discountCents: 100, taxCents: 80, tipCents: 20,
  };
  const change = (revision: number, action: string, values: object = {}) =>
    invoke("change_manual_order", workspace, actor, id, revision, action, values);
  await db.query("insert into public.recipe_versions(id,workspace_id,document) values ($1,$2,$3)", [version, workspace, testedRecipe]);
  await db.query("insert into public.recipe_approvals values ($1,$2)", [workspace, version]);
  await expect(invoke("create_manual_order", workspace, outsider, id, data)).rejects.toMatchObject({ code: "42501" });
  await expect(invoke("create_manual_order", workspace, actor, id, data)).resolves.toBe(id);
  await expect(invoke("create_manual_order", workspace, actor, id, data)).resolves.toBe(id);
  await expect(invoke("create_manual_order", workspace, actor, id, { ...data, channel: "phone" })).rejects.toMatchObject({ code: "23505" });
  await expect(invoke("order_history", workspace, { view: "review", query: data.buyer })).resolves.toMatchObject([
    { id, status: "held", manual_channel: "text", total: 2000 },
  ]);
  type DashboardOrders = { orders: { id: string; status: string }[] };
  expect((await invoke<DashboardOrders>("snapshot", workspace)).orders).not.toContainEqual(expect.objectContaining({ id }));
  await expect(change(0, "confirm")).resolves.toBe(true);
  await expect(change(0, "confirm")).resolves.toBe(true);
  expect((await invoke<DashboardOrders>("snapshot", workspace)).orders).toContainEqual(expect.objectContaining({ id, status: "held" }));
  await invoke("map_pickup_line", workspace, actor, id, "manual-1", {
    parts: [{ versionId: version, units: 6 }], packaging: [{ name: "Box", quantity: 1, unit: "each" }],
  });
  await expect(invoke("production_snapshot", workspace)).resolves.toContainEqual(expect.objectContaining({
    order_id: id, units_required: 12, pickup_at: pickup.replace(".000Z", "+00:00"),
  }));
  const paymentRecord = { method: "external", reference: "fixture-external-1", receivedAt: placedAt, amount: 2000 };
  await expect(change(1, "record_payment", { ...paymentRecord, amount: 1999 })).rejects.toMatchObject({ code: "23514" });
  await expect(payment(id, { id: "fixture-unrelated-square", status: "paid", amount: 2000, refund: 0,
    updatedAt: new Date().toISOString() }, "fixture-square-manual-reference")).resolves.toBe("unlinked");
  await expect(invoke("cancel_fulfillment", workspace, id)).rejects.toMatchObject({ code: "23514" });
  await expect(change(1, "record_payment", paymentRecord)).resolves.toBe(true);
  await expect(change(1, "record_payment", paymentRecord)).resolves.toBe(true);
  await expect(change(1, "record_payment", { ...paymentRecord, reference: "other" })).resolves.toBe(false);
  await expect(invoke("order_details", workspace, id)).resolves.toMatchObject({
    id, status: "paid", payment_id: null, provider: null, total: 2000,
    manual: { payment_method: "external", payment_reference: paymentRecord.reference, tax_cents: 80 },
  });
  const ledger = await db.query("select category,cents,tax_cents from bakery.manual_money_records where workspace=$1 and id=$2", [workspace, id]);
  expect(ledger.rows).toEqual([{ category: "other_sale", cents: 2000, tax_cents: 80 }]);
  await expect(change(1, "reschedule", { pickup: pickup2 })).resolves.toBe(false);
  await expect(change(2, "reschedule", { pickup: pickup2 })).resolves.toBe(true);
  await expect(change(3, "cancel", { reason: "Fixture order customer canceled" })).resolves.toBe(true);
  await expect(change(3, "cancel", { reason: "Fixture order customer canceled" })).resolves.toBe(true);
  await expect(invoke("order_details", workspace, id)).resolves.toMatchObject({
    status: "paid", refund: 0, audit: [expect.objectContaining({ action: "manual_order_cancel" }), ...Array(5).fill(expect.any(Object))],
  });
  expect((await db.query("select units_required from bakery.production_requirements where workspace=$1 and order_id=$2",
    [workspace, id])).rows).toEqual([{ units_required: 0 }]);
  expect((await db.query("select cents from bakery.manual_money_records where id=$1", [id])).rows).toEqual([{ cents: 2000 }]);
});

it("prevents recording the same external payment against two manual orders", async () => {
  const paidAt = new Date(Date.now() - 3_600_000).toISOString();
  const ids = [randomUUID(), randomUUID()];
  const details = { channel: "instagram", buyer: "Fixture buyer", placedAt: paidAt, pickup: pickup2,
    items: [{ label: "Loaf", unitCents: 1200, quantity: 1 }], discountCents: 0, tipCents: 0 };
  const pay = (id: string, reference: string) =>
    invoke("change_manual_order", workspace, actor, id, 0, "record_payment",
      { amount: 1200, receivedAt: paidAt, method: "external", reference });
  for (const id of ids) await invoke("create_manual_order", workspace, actor, id, details);
  await expect(pay(ids[0], "Fixture-One-External-Payment")).resolves.toBe(true);
  await expect(pay(ids[1], "fixture-one-external-payment")).rejects.toMatchObject({ code: "23505" });
  await expect(invoke("order_details", workspace, ids[1])).resolves.toMatchObject({ status: "held" });
  expect((await db.query("select id::text from bakery.manual_money_records where id in ($1,$2)", ids)).rows).toEqual([{ id: ids[0] }]);
  await expect(invoke("change_manual_order", workspace, actor, ids[1], 0, "record_payment", {
    amount: 1200, receivedAt: paidAt, method: "cash",
  })).resolves.toBe(true);
  expect((await db.query("select category,cents from bakery.manual_money_records where id=$1", [ids[1]])).rows)
    .toEqual([{ category: "cash_sale", cents: 1200 }]);
  await expect(invoke("order_details", workspace, ids[1])).resolves.toMatchObject({
    status: "paid", payment_id: null, manual: { payment_method: "cash" },
  });
});

it("links exact Square customer identities and keeps namesakes and test customers separate", async () => {
  const buyer = "Fixture Customer Directory";
  const email = "customer-privacy@example.test";
  async function importOrder(key: string, customerId: string, sandbox = false) {
    const id = randomUUID();
    await invoke("sync_square_pickup", workspace, id, {
      squareOrderId: "customer-order-" + key, buyer, email, pickup, amount: 1200, test: sandbox,
      items: [{ id: "loaf", label: "Loaf", quantity: 1, mapping: null }],
    }, { id: "customer-payment-" + key, amount: 1200, status: "paid", refund: 0, updatedAt: pickup },
    "fixture-customer-" + key, {
      updatedAt: pickup, pickup, version: 1, state: "RESERVED", uid: "fixture-pickup", lines: { loaf: ["Loaf", 1] },
    }, { customerId });
    return id;
  }
  const a = await importOrder("one", "fixture-customer-one");
  const b = await importOrder("two", "fixture-customer-one");
  const sameName = await importOrder("three", "fixture-customer-other");
  const sandbox = await importOrder("sandbox", "fixture-customer-sandbox", true);
  const clients = await invoke<{ id: string; square_id: string }[]>("search_customers", workspace, buyer, 0);
  expect(clients).toHaveLength(2);
  const first = clients.find((client) => client.square_id === "fixture-customer-one")!;
  const other = clients.find((client) => client.square_id === "fixture-customer-other")!;
  await expect(invoke("customer_details", workspace, null, a)).resolves.toMatchObject({
    id: first.id, orders: expect.arrayContaining([expect.objectContaining({ id: a }), expect.objectContaining({ id: b })]),
    completed: 0, upcoming: 2, emailConsent: null, smsConsent: null,
  });
  await expect(invoke("customer_details", workspace, null, b)).resolves.toMatchObject({ id: first.id });
  await expect(invoke("customer_details", workspace, null, sameName)).resolves.toMatchObject({ id: other.id });
  await expect(invoke("customer_details", workspace, null, sandbox)).resolves.toBeNull();
  await expect(invoke("customer_details", randomUUID(), first.id, null)).resolves.toBeNull();
  await expect(invoke("review_customer_order", workspace, actor, a, other.id)).rejects.toMatchObject({ code: "40001" });
  await expect(invoke("update_customer", workspace, outsider, first.id, 0, { name: buyer })).rejects.toMatchObject({ code: "42501" });
  await expect(invoke("update_customer", workspace, actor, first.id, 0, { name: "Reviewed fixture contact", note: "Review note" })).resolves.toBe(true);
  await importOrder("four", "fixture-customer-one");
  await expect(invoke("customer_details", workspace, first.id, null)).resolves.toMatchObject({
    name: "Reviewed fixture contact", note: "Review note", email: null, upcoming: 3,
  });
});

it("requires an explicit link for manually entered orders that share the same buyer name", async () => {
  const id = randomUUID();
  const subsequent = randomUUID();
  const buyer = "Same Name Manual Fixture";
  const order = { buyer, channel: "phone", placedAt: new Date(Date.now() - 3_600_000).toISOString(),
    pickup: pickup2, items: [{ label: "Loaf", unitCents: 1200, quantity: 1 }], discountCents: 0, tipCents: 0 };
  for (const target of [id, subsequent]) await invoke("create_manual_order", workspace, actor, target, order);
  await expect(invoke("customer_details", workspace, null, id)).resolves.toBeNull();
  const reviewed = await invoke<string>("review_customer_order", workspace, actor, id, null);
  await expect(invoke("review_customer_order", workspace, actor, id, null)).resolves.toBe(reviewed);
  await expect(invoke("customer_details", workspace, null, subsequent)).resolves.toBeNull();
  await expect(invoke("review_customer_order", workspace, actor, subsequent, reviewed)).resolves.toBe(reviewed);
  await expect(invoke("customer_details", workspace, reviewed, null)).resolves.toMatchObject({
    id: reviewed, orders: expect.arrayContaining([expect.objectContaining({ id }), expect.objectContaining({ id: subsequent })]),
  });
});

it("shares staff and storefront pickup and product capacity and releases only the authorized booking", async () => {
  const kitchen = randomUUID();
  const window = randomUUID();
  const manual = randomUUID();
  const replacement = randomUUID();
  const middle = "2090-12-09T17:00:00.000Z";
  const draft = {
    buyer: "Shared pickup fixture", channel: "phone", windowId: window,
    placedAt: new Date(Date.now() - 1_000_000).toISOString(), pickup,
    items: [{ label: "Cookie box", quantity: 1, unitCents: 1200, variantId: "cookie" }],
    discountCents: 0, tipCents: 0, confirmed: true,
  };
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen, actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Shared',now()-interval '1 hour','2090-12-09','open')", [window, kitchen]);
  await db.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,'cookie','Cookies',1200,1),($1,'roll','Rolls',1300,3)", [window]);
  await db.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1),($1,$3,1),($1,$4,1)", [window, pickup, pickup2, middle]);
  const guest = (id: string, when: string, items: object) => invoke("reserve", kitchen, id, window, {
    buyer: "Guest fixture", email: "guest@example.test", pickup: when, items,
  });
  const staff = (id: string, data = draft) => invoke("create_manual_order", kitchen, actor, id, data);
  const change = (id: string, revision: number, action: string, data: object) =>
    invoke("change_manual_order", kitchen, actor, id, revision, action, data);
  await expect(invoke("create_manual_order", kitchen, actor, randomUUID(), { ...draft, windowId: undefined }))
    .rejects.toThrow("Choose the ordering window");
  await expect(staff(manual)).resolves.toBe(manual);
  await expect(invoke("begin_payment", kitchen, manual)).rejects.toThrow("Reservation not found");
  await expect(guest(randomUUID(), pickup, { roll: 1 })).rejects.toThrow("Pickup time");
  await expect(guest(randomUUID(), pickup2, { cookie: 1 })).rejects.toThrow("sold out");
  await expect(invoke("manual_pickup_choices", kitchen)).resolves.toMatchObject([{
    id: window, slots: [{ open: false }, { open: true }, { open: true }],
    variants: [{ id: "cookie", remaining: 0 }, { id: "roll", remaining: 3 }],
  }]);

  const booked = randomUUID();
  await guest(booked, pickup2, { roll: 1 });
  await expect(change(manual, 0, "reschedule", { pickup: pickup2, windowId: window })).rejects.toThrow("available pickup");
  await expect(change(manual, 0, "reschedule", { pickup: middle, windowId: window })).resolves.toBe(true);
  const paidLater = new Date(Date.now() - 1000).toISOString();
  await expect(change(manual, 1, "record_payment", { receivedAt: paidLater, amount: 1200, method: "cash" })).resolves.toBe(true);
  await expect(change(manual, 2, "cancel", { reason: "Confirmed canceled pickup" })).resolves.toBe(true);
  await expect(staff(replacement, { ...draft, pickup: middle, confirmed: false })).resolves.toBe(replacement);
  const third = randomUUID();
  await guest(third, middle, { cookie: 1 });
  await expect(change(replacement, 0, "confirm", {})).rejects.toThrow("available pickup");
  await expect(change(manual, 2, "cancel", { reason: "Confirmed canceled pickup" })).resolves.toBe(true);
  await expect(guest(randomUUID(), middle, { roll: 1 })).rejects.toThrow("Pickup time");
});

it("rechecks the pickup before payment if a legacy Square order reached the shared ledger", async () => {
  const kitchen = randomUUID();
  const window = randomUUID();
  const guest = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Late import',now()-interval '1 hour','2090-12-09','open')", [window, kitchen]);
  await db.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,'cookie','Cookies',1200,2)", [window]);
  await db.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1)", [window, pickup]);
  await invoke("reserve", kitchen, guest, window, { buyer: "Fixture guest", email: "fixture@example.test", pickup, items: { cookie: 1 } });
  await invoke("import_square_pickup", kitchen, randomUUID(), {
    squareOrderId: "late-fixture-order", buyer: "Earlier fixture order", pickup, amount: 1200, test: false,
    items: [{ id: "cookie", label: "Cookies", quantity: 1, mapping: null }],
  }, { id: "late-fixture-payment", status: "paid", amount: 1200, refund: 0, updatedAt: pickup }, null);
  await expect(invoke("begin_payment", kitchen, guest)).rejects.toThrow("Reservation is no longer available");
  const hold = await db.query("select status,payment_id from bakery.orders where id=$1", [guest]);
  expect(hold.rows).toEqual([{ status: "held", payment_id: null }]);
});

it("flags a Square move into a full shared slot until the conflict is resolved", async () => {
  const kitchen = randomUUID();
  const window = randomUUID();
  const moved = randomUUID();
  const manual = randomUUID();
  const payment = { id: "square-move-full-payment", amount: 1200, status: "paid", refund: 0, updatedAt: pickup };
  const order = { squareOrderId: "square-move-full-order", buyer: "Square move fixture",
    amount: 1200, test: false, pickup, items: [{ id: "cookie", label: "Cookies", quantity: 1, mapping: null }] };
  const fulfillment = { updatedAt: pickup, pickup, version: 1, state: "RESERVED",
    uid: "fixture-pickup-full", lines: { cookie: ["Cookies", 1] } };
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen, actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Shared window',now()-interval '1 hour','2090-12-09','open')", [window, kitchen]);
  await db.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,'cookie','Cookies',1200,2)", [window]);
  await db.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1),($1,$3,1)", [window, pickup, pickup2]);
  await invoke("sync_square_pickup", kitchen, moved, order, payment, "initial-move", fulfillment, {});
  await invoke("create_manual_order", kitchen, actor, manual, {
    buyer: "Manual fixture", placedAt: new Date(Date.now()-1000).toISOString(), pickup: pickup2,
    confirmed: true, channel: "text", windowId: window, discountCents: 0, tipCents: 0,
    items: [{ label: "Cookies", variantId: "cookie", quantity: 1, unitCents: 1200 }],
  });
  const change = { ...fulfillment, updatedAt: pickup2, pickup: pickup2, version: 2 };
  const update = () => invoke("sync_square_pickup", kitchen, moved, { ...order, pickup: pickup2 }, payment, null, change, {});
  await expect(update()).resolves.toBe("order_conflict");
  await expect(invoke("order_details", kitchen, moved)).resolves.toMatchObject({ pickup_at: pickup.replace(".000Z", "+00:00") });
  await invoke("change_manual_order", kitchen, actor, manual, 0, "cancel", { reason: "Fixture pickup canceled" });
  await expect(update()).resolves.toBe("applied");
  await expect(invoke("order_details", kitchen, moved)).resolves.toMatchObject({ pickup_at: pickup2.replace(".000Z", "+00:00") });
});

it("requires an exact Square order binding and retains capacity until a verified terminal change", async () => {
  const kitchen = randomUUID();
  const window = randomUUID();
  const checkout = randomUUID();
  const newCheckout = randomUUID();
  const pending = randomUUID();
  const variant = "cookie-six";
  const oldTime = "2090-12-11T15:00:00.000Z";
  const newTime = "2090-12-11T16:00:00.000Z";
  const thirdTime = "2090-12-11T17:00:00.000Z";
  await db.query("insert into public.workspaces values ($1)", [kitchen]);
  await db.query("insert into public.workspace_members values ($1,$2)", [kitchen, actor]);
  await db.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'App checkout',now()-interval '1 day','2090-12-11','open')", [window, kitchen]);
  await db.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,$2,'Cookie box',1200,5)", [window, variant]);
  await db.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1),($1,$3,1),($1,$4,1)", [window, oldTime, newTime, thirdTime]);
  await invoke("edit_checkout_variant", kitchen, actor, {
    id: variant, label: "Cookie box", variationId: "fixture-square-cookies", size: 6,
    flavors: { chocolate: "Chocolate Chip", mm: "M&M" }, active: true, revision: -1,
  });
  const reserve = (id: string, time: string) => invoke<{ quotedItems: { id: string; providerNote: string }[] }>("reserve_structured", kitchen, id, window, {
    buyer: "Sandbox Buyer", email: "sandbox-buyer@example.test", pickup: time, test: true, items: { [variant]: 1 },
    selections: [{ variantId: variant, catalogRevision: 0, quantity: 1, flavors: { chocolate: 3, mm: 3 } }],
  });
  const lines = (quote: Awaited<ReturnType<typeof reserve>>) =>
    Object.fromEntries(quote.quotedItems.map((item) => [item.id, ["fixture-square-cookies", 1, 1200, item.providerNote]]));
  const quote = await reserve(checkout, oldTime);
  expect(quote.quotedItems[0].providerNote).toBe("3 × Chocolate Chip, 3 × M&M");
  const squareOrder = "square-bound-checkout";
  const binding = { id: squareOrder, reference: checkout, environment: "sandbox", location: "bakery-location",
    application: "bakery-checkout", fulfillment: "fixture-fulfillment", pickup: oldTime, amount: 1200,
    unpaid: true, lines: lines(quote) };
  const begin = (data = binding) => invoke("bind_square_checkout", kitchen, checkout, data);
  await expect(invoke("begin_payment", kitchen, checkout)).rejects.toThrow("Verify the Square order before payment");
  await expect(begin({ ...binding, reference: randomUUID() })).rejects.toThrow("does not match");
  await expect(begin({ ...binding, lines: { [quote.quotedItems[0].id]: ["fixture-square-cookies", 1, 1200, "6 × M&M"] } })).rejects.toThrow("does not match");
  await expect(begin({ ...binding, unpaid: false })).rejects.toThrow("verified before payment");
  await expect(begin({ ...binding, pickup: newTime })).rejects.toThrow("does not match");
  await expect(begin()).resolves.toMatchObject({ status: "paying", squareOrderId: squareOrder, idempotencyKey: checkout });
  await expect(begin()).resolves.toMatchObject({ status: "paying" });
  await expect(begin({ ...binding, id: "unrelated-square-order" })).rejects.toThrow("conflicts");
  await expect(invoke("square_checkout_status", kitchen, checkout)).resolves.toMatchObject({ state: "paying", orderId: squareOrder });
  await expect(invoke("cancel_fulfillment", kitchen, checkout)).rejects.toThrow("cannot be cancelled");

  const payment = { id: "fixture-bound-payment", status: "paid", amount: 1200, refund: 0, updatedAt: oldTime,
    squareOrder, reference: checkout, location: binding.location, environment: binding.environment, application: binding.application };
  const fulfillment = { updatedAt: oldTime, pickup: oldTime, version: 1, state: "RESERVED",
    uid: binding.fulfillment, checkoutLines: binding.lines };
  const provider = { locationId: binding.location, lines: [] };
  const sync = (observed = payment, projection = fulfillment, event: string | null = null) =>
    invoke("sync_bound_checkout", kitchen, checkout, observed, event, projection, provider);
  await expect(invoke("apply_payment", kitchen, checkout, { ...payment, squareOrder: undefined }, null)).resolves.toBe("unlinked");
  await expect(sync({ ...payment, application: "other-app" })).resolves.toBe("order_conflict");
  await expect(sync(payment, { ...fulfillment, uid: "other-fulfillment" })).resolves.toBe("order_conflict");
  await expect(reserve(newCheckout, oldTime)).rejects.toThrow("Pickup time");
  await expect(sync(payment, fulfillment, "first-bound-payment")).resolves.toBe("applied");
  await expect(sync(payment, fulfillment, "first-bound-payment")).resolves.toBe("replayed");
  await expect(invoke("square_checkout_status", kitchen, checkout)).resolves.toMatchObject({
    state: "confirmed", orderId: squareOrder, paymentId: payment.id,
  });
  await expect(invoke("snapshot", kitchen)).resolves.toMatchObject({ orders: [] });
  await expect(invoke("sandbox_pickups", kitchen)).resolves.toMatchObject([{ id: checkout, status: "paid" }]);
  await db.query("update bakery.orders set square_fulfillment_checked_at=now()-interval '6 minutes' where id=$1", [checkout]);
  await expect(invoke("square_pickup_recheck", kitchen, true)).resolves.toContain(squareOrder);

  const moved = { ...fulfillment, pickup: newTime, version: 2, updatedAt: newTime };
  await expect(sync({ ...payment, updatedAt: newTime }, moved)).resolves.toBe("applied");
  await expect(invoke("square_checkout_status", kitchen, checkout)).resolves.toMatchObject({ pickup: newTime.replace(".000Z", "+00:00") });
  const fullyRefunded = { ...payment, refund: 1200, updatedAt: thirdTime };
  await expect(sync(fullyRefunded, moved)).resolves.toBe("applied");
  await expect(reserve(newCheckout, newTime)).rejects.toThrow("Pickup time");
  const canceled = { ...moved, state: "CANCELED", version: 3, updatedAt: thirdTime };
  await expect(sync(fullyRefunded, canceled)).resolves.toBe("applied");
  await expect(invoke("square_checkout_status", kitchen, checkout)).resolves.toMatchObject({ state: "released", reason: "fulfillment_canceled" });
  await reserve(newCheckout, newTime);
  await expect(sync(fullyRefunded, canceled)).resolves.toBe("applied");
  await expect(reserve(randomUUID(), newTime)).rejects.toThrow("Pickup time");

  const pendingQuote = await reserve(pending, thirdTime);
  const otherSquare = "square-bound-decline";
  await expect(invoke("bind_square_checkout", kitchen, pending, {
    ...binding, id: otherSquare, reference: pending, pickup: thirdTime, lines: lines(pendingQuote),
  })).resolves.toMatchObject({ status: "paying" });
  const decline = { ...payment, id: "fixture-declined-payment", squareOrder: otherSquare, reference: pending,
    status: "failed", updatedAt: thirdTime };
  await expect(invoke("sync_bound_checkout", kitchen, pending, decline, null, null, {})).resolves.toBe("applied");
  await expect(invoke("square_checkout_status", kitchen, pending)).resolves.toMatchObject({ state: "released", reason: "card_declined" });
  await reserve(randomUUID(), thirdTime);
});


it("starts each upcoming pickup page with its earliest eligible order without changing all-orders history", async () => {
  const isolated = randomUUID();
  await db.query("insert into public.workspaces values ($1)", [isolated]);
  await db.query(`
    insert into bakery.orders (id,workspace,buyer,pickup_at,total,status,test,input,items)
    select gen_random_uuid(),$1,'Pickup ' || day, '2090-12-01 15:00:00+00'::timestamptz + (day-1) * interval '1 day',
      1000,'paid',false,'{}'::jsonb,'[{"id":"box","label":"Cookies","quantity":1}]'::jsonb
    from generate_series(1,28) as fixture(day)
  `, [isolated]);
  const ascending = await invoke<{buyer: string}[]>("order_history", isolated, { view: "upcoming", page: 0 });
  expect(ascending.map((order) => order.buyer)).toEqual(Array.from({ length: 26 }, (_, index) => `Pickup ${index + 1}`));
  const next = await invoke<{buyer: string}[]>("order_history", isolated, { view: "upcoming", page: 1 });
  expect(next.map((order) => order.buyer)).toEqual(["Pickup 26", "Pickup 27", "Pickup 28"]);
  const newest = await invoke<{buyer: string}[]>("order_history", isolated, { view: "all", page: 0 });
  expect(newest[0]?.buyer).toBe("Pickup 28");
});


it("shows only confirmed subscribers within the requested workspace and protects counts from client roles", async () => {
  const bakery = randomUUID();
  const other = randomUUID();
  await db.query("insert into public.workspaces values ($1),($2)", [bakery, other]);
  await db.query(`
    insert into bakery.marketing_contacts (workspace,email,status)
    values ($1,'confirmed@example.test','confirmed'),($1,'pending@example.test','pending'),($1,'out@example.test','unsubscribed'),
      ($2,'other@example.test','confirmed')
  `, [bakery, other]);
  await db.query(`
    insert into bakery.sms_contacts(workspace,phone,status,requested_at)
    values ($1,'+12025550111','confirmed',now()),($1,'+12025550112','pending',now()),
      ($1,'+12025550113','stopped',now()),($2,'+12025550114','confirmed',now()),($2,'+12025550115','confirmed',now())
  `, [bakery, other]);
  expect(await invoke("subscriber_overview", bakery)).toEqual({ email: 1, sms: 1 });
  expect(await invoke("subscriber_overview", other)).toEqual({ email: 1, sms: 2 });
  await db.exec("set role authenticated");
  try {
    await expect(invoke("subscriber_overview", bakery)).rejects.toMatchObject({ code: "42501" });
  } finally { await db.exec("reset role"); }
});

it("adds a receipt once, maintains the weighted average through counts, and scopes costs to members", async () => {
  const item = randomUUID();
  const receipt = randomUUID();
  await invoke("add_inventory_item", workspace, actor, item, { name: "Notebook test butter", unit: "g", kind: "ingredient" });
  await invoke("move_inventory", workspace, actor, item, randomUUID(), 0, { kind: "count", quantity: 0 });
  const purchase = { itemId: item, revision: 1, cents: "2196", baseQuantity: "1814.36948", quantity: 4,
    unit: "lb", day: "2026-12-08", store: "Test store", source: "app" };
  await invoke("log_notebook_purchase",workspace,actor,receipt,purchase);
  await invoke("log_notebook_purchase",workspace,actor,receipt,purchase);
  const results = await db.query<{ purchases: number; audit: number }>(`select
    (select count(*)::int from bakery.notebook_purchases where id=$1) as purchases,
    (select count(*)::int from public.baking_audit where row_id=$1) as audit`,[receipt]);
  expect(results.rows[0]).toEqual({ purchases: 1, audit: 1 });
  const before = await invoke<import("../lib/notebook-costs").CostInputs>("notebook_cost_inputs",workspace,actor);
  expect(Number(before.items.find(({ id }) => id === item)?.average)).toBeCloseTo(.012103,6);
  await invoke("move_inventory",workspace,actor,item,randomUUID(),2,{ kind: "count",quantity:2000 });
  const after = await invoke<import("../lib/notebook-costs").CostInputs>("notebook_cost_inputs",workspace,actor);
  expect(Number(after.items.find(({ id }) => id === item)?.average)).toBeCloseTo(.012103,6);
  expect(await invoke("notebook_cost_inputs",workspace,outsider)).toBeNull();
  await expect(invoke("log_notebook_purchase",workspace,outsider,randomUUID(),purchase)).rejects.toThrow("Workspace access");
  await expect(invoke("log_notebook_purchase",workspace,actor,randomUUID(),purchase)).rejects.toThrow("Preview the purchase again");
});

it("freezes the historical material record at pickup rather than applying later receipt prices", async () => {
  const frozen = randomUUID();
  await db.query(`insert into bakery.orders(id,workspace,buyer,email,pickup_at,payment_updated_at,items,total,test,status)
    values($1,$2,'Fixture Customer','fixture@example.test','2090-12-10T18:00:00Z','2090-12-09T01:00:00Z',
    '[{"id":"loaf","label":"Loaf","quantity":1,"mapping":null}]',2100,false,'paid')`,[frozen,workspace]);
  await db.query("update bakery.orders set picked_up_at=now() where id=$1",[frozen]);
  const initial = await db.query<{ snapshot: unknown }>("select snapshot from bakery.notebook_order_cost_snapshots where order_id=$1",[frozen]);
  expect(initial.rows).toHaveLength(1);
  const stock = randomUUID();
  await invoke("add_inventory_item",workspace,actor,stock,{name:"Snapshot fixture flour",unit:"g",kind:"ingredient"});
  await invoke("move_inventory",workspace,actor,stock,randomUUID(),0,{kind:"count",quantity:0});
  await invoke("log_notebook_purchase",workspace,actor,randomUUID(),{ itemId:stock, revision:1, cents:"1000",
    baseQuantity:"1000",quantity:1,unit:"kg",day:"2026-12-08",source:"app" });
  const report = await invoke<import("../lib/notebook-costs").PaidCostOrder[]>("notebook_paid_orders",workspace,actor,"2090-12-08","2090-12-08");
  expect(report.find(({ id }) => id === frozen)?.materials).toEqual(initial.rows[0].snapshot);
  const pickupDay = await invoke<import("../lib/notebook-costs").PaidCostOrder[]>("notebook_paid_orders",workspace,actor,"2090-12-10","2090-12-10");
  expect(pickupDay.some(({ id }) => id === frozen)).toBe(false);
});
