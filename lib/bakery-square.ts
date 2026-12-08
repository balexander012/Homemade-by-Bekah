import { bakeryDeploymentEnv, bakeryFeatureEnabled } from "./deployment-config";
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { IntegrationError } from "./integration";
import { squareCookieAllocation, squareMiniJarFlavor, squareSelection } from "./bakery-square-selections";
import { bakeryRpc, sameSecret } from "./bakery-server";
import { queueSquareWork, runSquareWork, squareWorkEnabled, type SquareEnvironment, type SquareWorkKind } from "./bakery-square-work";

const paymentId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const money = z.object({ amount: z.number().int().nonnegative(), currency: z.literal("USD") });
const signedMoney = z.object({ amount: z.number().int(), currency: z.literal("USD") });
const iso = z.iso.datetime({ offset: true });
const squarePayment = z.object({
  id: paymentId, location_id: z.string(), reference_id: z.string().optional(), order_id: paymentId.optional(),
  application_details: z.object({ application_id: z.string().optional() }).optional(),
  customer_id: paymentId.nullish(), created_at: iso.optional(),
  card_details: z.object({ card_payment_timeline: z.object({ captured_at: iso.optional() }).optional() }).optional(),
  refund_ids: z.array(paymentId).max(100).optional(),
  processing_fee: z.array(z.object({ effective_at: iso.optional(), type: z.string().max(40), amount_money: signedMoney })).max(100).optional(),
  updated_at: iso, status: z.enum(["COMPLETED", "APPROVED", "PENDING", "FAILED", "CANCELED"]),
  amount_money: money, refunded_money: money.optional(),
});
type SquarePayment = z.infer<typeof squarePayment>;
const squareEvent = z.object({
  event_id: z.string().min(1).max(100), type: z.string(), merchant_id: paymentId.optional(),
  data: z.object({ id: z.string().optional(), object: z.object({ payment: z.object({ id: paymentId }).optional(),
    refund: z.object({ payment_id: paymentId }).optional(),
    order_created: z.object({ order_id: paymentId }).optional(),
    order_updated: z.object({ order_id: paymentId }).optional(),
    order_fulfillment_updated: z.object({ order_id: paymentId }).optional(),
  }).optional() }),
});

function config(): { token: string; location: string; mode: SquareEnvironment; origin: string } {
  const mode = process.env.BAKERY_SQUARE_MODE;
  const token = process.env.BAKERY_SQUARE_ACCESS_TOKEN;
  const location = process.env.BAKERY_SQUARE_LOCATION_ID;
  if (!token || !location || (mode !== "sandbox" && mode !== "production"))
    throw new IntegrationError("Square reconciliation is not configured.", 503);
  if (bakeryDeploymentEnv() === "preview" && mode !== "sandbox")
    throw new IntegrationError("Preview can only reconcile Square Sandbox orders.", 503);
  return { token, location, mode, origin: mode === "sandbox" ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com" };
}

export function structuredSquareEnvironment() {
  const { mode } = config();
  if (bakeryDeploymentEnv() === "production" && mode !== "production")
    throw new IntegrationError("This structured checkout cannot use Square Sandbox in Production.", 503);
  return mode;
}

async function squareRequest(path: string, search?: object) {
  const { token, origin } = config();
  const response = await fetch(origin + path, {
    headers: {
      Authorization: "Bearer " + token, "Square-Version": "2026-11-18",
      ...(search ? { "Content-Type": "application/json" } : {}),
    },
    ...(search ? { method: "POST", body: JSON.stringify(search) } : {}),
    cache: "no-store", signal: AbortSignal.timeout(8000), redirect: "error",
  });
  if (!response.ok) throw new IntegrationError("Square status is unavailable. The order is still held for review.", 503);
  return response.json();
}

export function paymentSnapshot(payment: SquarePayment, location: string, expected?: string) {
  const reference = z.uuid().safeParse(payment.reference_id);
  if (!reference.success || payment.location_id !== location || (expected && reference.data !== expected)) return null;
  const statuses = { COMPLETED: "paid", APPROVED: "pending", PENDING: "pending", FAILED: "failed", CANCELED: "cancelled" } as const;
  return { reference: reference.data, data: { id: payment.id, status: statuses[payment.status],
    amount: payment.amount_money.amount, refund: payment.refunded_money?.amount ?? 0, updatedAt: payment.updated_at } };
}

const squareOrder = z.object({
  reference_id: z.string().max(40).nullish(), id: paymentId, location_id: z.string(), total_money: money,
  version: z.number().int().positive().optional(), updated_at: iso.optional(), created_at: iso.optional(),
  customer_id: paymentId.nullish(), state: z.string().optional(),
  total_tax_money: money.optional(), total_discount_money: money.optional(), total_tip_money: money.optional(),
  total_service_charge_money: money.optional(),
  line_items: z.array(z.object({
    uid: paymentId, name: z.string().trim().min(1).max(200), note: z.string().trim().max(1000).optional(),
    quantity: z.string().regex(/^[1-9][0-9]{0,3}$/),
    catalog_object_id: paymentId.nullish(), base_price_money: money.nullish(), gross_sales_money: money.optional(),
    modifiers: z.array(z.object({
      uid: paymentId, catalog_object_id: paymentId.nullish(), name: z.string().max(200).optional(),
      quantity: z.string().max(20).optional(),
    })).max(50).optional(),
  })).min(1).max(50),
  fulfillments: z.array(z.object({
    type: z.string(), uid: paymentId.optional(),
    state: z.enum(["PROPOSED", "RESERVED", "PREPARED", "COMPLETED", "CANCELED", "FAILED"]).optional(),
    pickup_details: z.object({
      pickup_at: z.iso.datetime({ offset: true }),
      recipient: z.object({ display_name: z.string().trim().min(1).max(120),
        email_address: z.email().max(254).optional(), phone_number: z.string().max(50).optional() }),
      note: z.string().max(1000).optional(),
    }).optional(),
  })).length(1),
  tenders: z.array(z.object({ payment_id: paymentId, amount_money: money })).max(1).default([]),
});

type SquareOrder = z.infer<typeof squareOrder>;

function checkoutLineFingerprint(order: SquareOrder) {
  if (new Set(order.line_items.map(({ uid }) => uid)).size !== order.line_items.length ||
    order.line_items.some((item) => !item.catalog_object_id || !item.base_price_money || item.modifiers?.length)) return null;
  return Object.fromEntries(order.line_items.map((item) =>
    [item.uid, [item.catalog_object_id, Number(item.quantity), item.base_price_money!.amount, item.note || null]]));
}

export function squareOrderBinding(raw: unknown, orderId: string, reference: string, location: string) {
  const parsed = squareOrder.safeParse(raw);
  if (!parsed.success) return null;
  const order = parsed.data;
  const pickup = order.fulfillments[0];
  const lines = checkoutLineFingerprint(order);
  if (order.id !== orderId || order.location_id !== location || order.reference_id !== reference ||
    order.state === "CANCELED" || pickup.type !== "PICKUP" || pickup.state === "CANCELED" || pickup.state === "FAILED" ||
    !pickup.uid || !pickup.pickup_details || !lines) return null;
  return { id: order.id, reference: order.reference_id, location: order.location_id,
    amount: order.total_money.amount, pickup: pickup.pickup_details.pickup_at,
    fulfillment: pickup.uid, unpaid: order.tenders.length === 0 && order.state !== "COMPLETED", lines };
}

export async function beginSquareCheckout(id: string, squareOrderId: string) {
  const environment = structuredSquareEnvironment();
  const { location } = config();
  const application = paymentId.safeParse(process.env.BAKERY_SQUARE_CHECKOUT_APP_ID);
  if (!application.success) throw new IntegrationError("The Square checkout application is not configured.", 503);
  const snapshot = squareOrderBinding(await retrieveOrder(squareOrderId), squareOrderId, id, location);
  if (!snapshot) throw new IntegrationError("Square did not confirm the original reserved order.", 409);
  return bakeryRpc("bakery_bind_square_checkout", { p_id: id, p_data: { ...snapshot, application: application.data, environment } });
}

function eligibleCheckout(payment: SquarePayment, location: string, application?: string) {
  return Boolean(application && payment.application_details?.application_id === application &&
    payment.location_id === location && payment.order_id && !payment.reference_id && payment.status === "COMPLETED");
}

export function linkedPickup(
  payment: SquarePayment, rawOrder: unknown, location: string, application: string, test: boolean, expectedReference?: string,
) {
  if (expectedReference
    ? payment.reference_id !== expectedReference || payment.location_id !== location ||
      payment.application_details?.application_id !== application || payment.status !== "COMPLETED"
    : !eligibleCheckout(payment, location, application)) return null;
  const parsed = squareOrder.safeParse(rawOrder);
  if (!parsed.success) return null;
  const order = parsed.data;
  const fulfillment = order.fulfillments[0];
  if (order.id !== payment.order_id || order.location_id !== location || order.total_money.amount !== payment.amount_money.amount ||
      (expectedReference && order.reference_id !== expectedReference) ||
      order.tenders[0]?.payment_id !== payment.id || order.tenders[0].amount_money.amount !== payment.amount_money.amount ||
      fulfillment.type !== "PICKUP" || !fulfillment.pickup_details ||
      new Set(order.line_items.map((item) => item.uid)).size !== order.line_items.length) return null;
  const pickup = fulfillment.pickup_details;
  const digest = createHash("sha256").update(JSON.stringify([location, order.id])).digest("hex");
  const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const items = order.line_items.map((item) => ({
    id: item.uid, label: item.note ? item.name + " · " + item.note : item.name,
    quantity: Number(item.quantity), mapping: null,
    cookieAllocation: squareCookieAllocation(item), miniJarFlavor: squareMiniJarFlavor(item),
  }));
  const fulfillmentState = order.state === "CANCELED" && fulfillment.state !== "COMPLETED" ? "CANCELED" : fulfillment.state;
  const fulfillmentSnapshot = order.version && order.updated_at && fulfillment.uid && fulfillmentState ? {
    uid: fulfillment.uid, state: fulfillmentState, version: order.version, updatedAt: order.updated_at,
    pickup: pickup.pickup_at, lines: Object.fromEntries(items.map(({ id, label, quantity }) => [id, [label, quantity]])),
    ...(expectedReference ? { checkoutLines: checkoutLineFingerprint(order) } : {}),
  } : null;
  const providerDetails = {
    locationId: location, applicationId: application,
    customerId: order.customer_id && payment.customer_id && order.customer_id !== payment.customer_id
      ? null : order.customer_id ?? payment.customer_id ?? null,
    placedAt: order.created_at ?? null, paymentCreatedAt: payment.created_at ?? null,
    paymentCapturedAt: payment.card_details?.card_payment_timeline?.captured_at ?? null,
    phone: pickup.recipient.phone_number ?? null, instructions: pickup.note ?? null, currency: "USD",
    taxCents: order.total_tax_money?.amount ?? null, discountCents: order.total_discount_money?.amount ?? null,
    tipCents: order.total_tip_money?.amount ?? null, serviceChargeCents: order.total_service_charge_money?.amount ?? null,
    subtotalCents: order.line_items.every((item) => item.gross_sales_money)
      ? order.line_items.reduce((sum, item) => sum + item.gross_sales_money!.amount, 0) : null,
    refundIds: payment.refund_ids ?? [],
    processingFees: payment.processing_fee?.map((fee) => ({
      effectiveAt: fee.effective_at, type: fee.type, cents: fee.amount_money.amount,
    })) ?? null,
    lines: order.line_items.map((item) => ({
      id: item.uid, name: item.name, quantity: Number(item.quantity), grossCents: item.gross_sales_money?.amount ?? null,
      variationId: item.catalog_object_id ?? null, note: item.note ?? null, selection: squareSelection(item),
      modifiers: item.modifiers?.map((modifier) => ({
        id: modifier.uid, catalogId: modifier.catalog_object_id ?? null, name: modifier.name ?? null, quantity: modifier.quantity ?? null,
      })) ?? [],
    })),
  };
  return { id, fulfillment: fulfillmentSnapshot, providerDetails, order: {
    squareOrderId: order.id, buyer: pickup.recipient.display_name, email: pickup.recipient.email_address ?? null,
    pickup: pickup.pickup_at, amount: payment.amount_money.amount, test,
    items,
  } };
}

type ReconciliationResult = "applied" | "ignored" | "stale" | "replayed" | "unlinked" | "order_conflict";

async function apply(
  payment: SquarePayment, event?: string, expected?: string, fetchedOrder?: unknown,
): Promise<ReconciliationResult> {
  const { location, mode } = config();
  const snapshot = paymentSnapshot(payment, location, expected);
  if (snapshot) {
    // The Square-only Edge rollout can run before the structured checkout migration.
    const legacyEdgeCheckout = process.env.DENO_DEPLOYMENT_ID && process.env.BAKERY_AUTOMATION_CHECKOUT_SCHEMA === "legacy";
    const binding = legacyEdgeCheckout ? null : await bakeryRpc<{
      square_order_id: string; environment: SquareEnvironment; location_id: string; application_id: string;
    } | null>("bakery_square_checkout_link", { p_id: snapshot.reference });
    if (!binding) return bakeryRpc<ReconciliationResult>("bakery_apply_payment", {
      p_id: snapshot.reference, p_payment: snapshot.data, p_event: event ?? null,
    });
    if (binding.environment !== mode || binding.square_order_id !== payment.order_id ||
      binding.location_id !== payment.location_id || binding.application_id !== payment.application_details?.application_id)
      return "order_conflict";
    const linked = payment.status === "COMPLETED"
      ? linkedPickup(payment, fetchedOrder ?? await retrieveOrder(binding.square_order_id),
        location, binding.application_id, mode === "sandbox", snapshot.reference)
      : null;
    if (payment.status === "COMPLETED" && (!linked?.fulfillment || !linked.fulfillment.checkoutLines)) return "order_conflict";
    const result = await bakeryRpc<ReconciliationResult>("bakery_sync_bound_checkout", {
      p_id: snapshot.reference, p_event: event ?? null,
      p_payment: { ...snapshot.data, reference: snapshot.reference, squareOrder: binding.square_order_id,
        location, environment: mode, application: binding.application_id },
      p_fulfillment: linked?.fulfillment ?? null, p_details: linked?.providerDetails ?? {},
    });
    if (bakeryFeatureEnabled("SQUARE_FINANCE") && mode === "production" && payment.refund_ids?.length &&
      result !== "unlinked" && result !== "order_conflict") await reconcileFinancialRefunds(payment, snapshot.reference);
    return result;
  }
  if (expected) throw new IntegrationError("This Square payment is not linked to this checkout reference and location.", 409);
  const app = process.env.BAKERY_SQUARE_CHECKOUT_APP_ID;
  if (!app || !eligibleCheckout(payment, location, app)) return "ignored";
  const order = fetchedOrder ?? await retrieveOrder(payment.order_id!);
  const linked = linkedPickup(payment, order, location, app, mode === "sandbox");
  if (!linked) return "unlinked";
  const canonical = paymentSnapshot({ ...payment, reference_id: linked.id }, location)!;
  const args = { p_id: linked.id, p_data: linked.order, p_payment: canonical.data, p_event: event ?? null };
  if (!squareWorkEnabled() || !linked.fulfillment)
    return bakeryRpc<ReconciliationResult>("bakery_import_square_pickup", args);
  const result = await bakeryRpc<ReconciliationResult>("bakery_sync_square_pickup", {
    ...args, p_fulfillment: linked.fulfillment, p_details: linked.providerDetails,
  });
  if (bakeryFeatureEnabled("SQUARE_FINANCE") && mode === "production" && payment.refund_ids?.length &&
      result !== "unlinked" && result !== "order_conflict")
    await reconcileFinancialRefunds(payment, linked.id);
  return result;
}

async function reconcileFinancialRefunds(payment: SquarePayment, orderId: string) {
  const ids = payment.refund_ids ?? [];
  if (ids.length > 5) throw new IntegrationError("This payment has refunds that require a scoped review.", 409);
  const records = await Promise.all(ids.map(async (id) => {
    const data = z.object({ refund: z.object({
      id: paymentId, payment_id: paymentId, location_id: paymentId, amount_money: money,
      created_at: iso, updated_at: iso, status: z.enum(["PENDING", "COMPLETED", "REJECTED", "FAILED"]),
      processing_fee: z.array(z.object({ amount_money: signedMoney })).max(100).optional(),
    }) }).parse(await squareRequest("/v2/refunds/" + id));
    const refund = data.refund;
    if (refund.id !== id || refund.payment_id !== payment.id || refund.location_id !== payment.location_id)
      throw new IntegrationError("A Square refund did not match the sale.", 409);
    return { id, payment: payment.id, orderId, createdAt: refund.created_at, updatedAt: refund.updated_at,
      status: refund.status, amount: refund.amount_money.amount,
      fee: refund.processing_fee?.reduce((total, entry) => total + entry.amount_money.amount, 0) ?? null };
  }));
  await bakeryRpc("bakery_square_financial_refunds", { p_payment: payment.id, p_data: records });
}

async function retrieveOrder(id: string) {
  return z.object({ order: z.unknown() }).parse(await squareRequest("/v2/orders/" + paymentId.parse(id))).order;
}

async function retrievePayment(id: string) {
  const { payment } = z.object({ payment: squarePayment }).parse(await squareRequest("/v2/payments/" + paymentId.parse(id)));
  if (payment.id !== id) throw new IntegrationError("Square payment did not match the requested record.", 409);
  return payment;
}

async function reconcileOrder(id: string): Promise<ReconciliationResult> {
  const order = await retrieveOrder(id);
  const candidate = z.object({
    id: paymentId, location_id: z.string(),
    tenders: z.array(z.object({ payment_id: paymentId.optional() })).optional(),
  }).parse(order);
  if (candidate.id !== id || candidate.location_id !== config().location) return "ignored";
  const tenders = candidate.tenders;
  // A later payment event can link an order that was created before payment.
  if (!tenders?.length) return "ignored";
  if (tenders.length !== 1 || !tenders[0].payment_id) return "order_conflict";
  const payment = await retrievePayment(tenders[0].payment_id);
  if (payment.order_id !== id) return "order_conflict";
  return apply(payment, undefined, undefined, order);
}

export async function reconcilePayment(id: string, event?: string, reference?: string) {
  return apply(await retrievePayment(id), event, reference);
}

export async function reconcilePayments({ deadline = Date.now() + 35_000, automatic = false }: {
  deadline?: number; automatic?: boolean;
} = {}) {
  // Store progress only after processing every page. Overlap catches eventual
  // consistency; payment versions and IDs make replay safe.
  const checkpoint = await bakeryRpc<string | null>("bakery_reconcile_checkpoint", { p_until: null });
  const now = Date.now();
  const previousSync = checkpoint ? Date.parse(checkpoint) : now - 7 * 86400000;
  if (automatic && now - previousSync < 120_000) return 0;
  const until = new Date(now).toISOString();
  const from = new Date(previousSync - 3600000).toISOString();
  const { location, mode } = config();
  const workEnabled = squareWorkEnabled();
  const query = new URLSearchParams({
    location_id: location, updated_at_begin_time: from, updated_at_end_time: until, sort_field: "UPDATED_AT", sort_order: "ASC",
  });
  let applied = 0;
  for (;;) {
    if (Date.now() > deadline) throw new IntegrationError("Square reconciliation will resume from its last checkpoint.", 503);
    const page = z.object({ payments: z.array(z.unknown()).default([]), cursor: z.string().optional() })
      .parse(await squareRequest("/v2/payments?" + query));
    for (const candidate of page.payments) {
      const payment = squarePayment.safeParse(candidate);
      if (!payment.success) {
        const id = z.object({ id: paymentId, location_id: z.literal(location) }).safeParse(candidate);
        if (workEnabled && id.success) await queueSquareWork(mode, "payment", id.data.id, null, true);
        continue;
      }
      if (payment.data.location_id !== location) continue;
      let result: ReconciliationResult;
      try {
        result = await apply(payment.data);
      } catch (error) {
        if (!workEnabled) throw error;
        await queueSquareWork(mode, "payment", payment.data.id, null, true);
        continue;
      }
      if (result === "unlinked" || result === "order_conflict") {
        if (workEnabled) await queueSquareWork(mode, "payment", payment.data.id, null, true);
        else if (!payment.data.reference_id)
          throw new IntegrationError("A paid checkout order needs reconciliation before advancing the checkpoint.", 503);
      }
      if (result === "applied") applied++;
    }
    if (!page.cursor) break;
    if (query.get("cursor") === page.cursor) throw new IntegrationError("Square pagination did not advance.", 503);
    query.set("cursor", page.cursor);
  }
  if (workEnabled) await queueChangedSquarePickups({ from, until, deadline, mode, location });
  await bakeryRpc("bakery_reconcile_checkpoint", { p_until: until });
  return applied;
}

async function queueChangedSquarePickups({ from, until, deadline, mode, location }: {
  from: string; until: string; deadline: number; mode: SquareEnvironment; location: string;
}) {
  let cursor: string | undefined;
  do {
    if (Date.now() + 8000 > deadline)
      throw new IntegrationError("Square reconciliation will resume from its last checkpoint.", 503);
    const page = z.object({ order_entries: z.array(z.object({
      order_id: paymentId, location_id: z.string(),
    })).default([]), cursor: z.string().optional() }).parse(await squareRequest("/v2/orders/search", {
      location_ids: [location], limit: 100, return_entries: true, cursor,
      query: {
        filter: { date_time_filter: { updated_at: { start_at: from, end_at: until } },
          fulfillment_filter: { fulfillment_types: ["PICKUP"] } },
        sort: { sort_field: "UPDATED_AT", sort_order: "ASC" },
      },
    }));
    for (const entry of page.order_entries) {
      if (Date.now() > deadline)
        throw new IntegrationError("Square reconciliation will resume from its last checkpoint.", 503);
      if (entry.location_id === location) await queueSquareWork(mode, "order", entry.order_id, null, true);
    }
    if (page.cursor && page.cursor === cursor) throw new IntegrationError("Square pickup search cursor did not advance.", 503);
    cursor = page.cursor;
  } while (cursor);
}

export const squareBackfill = z.object({
  action: z.literal("backfill_future_pickups"),
  from: iso, until: iso, cursor: z.string().min(1).max(4096).optional(),
}).refine(({ from, until }) => {
  const duration = Date.parse(until) - Date.parse(from);
  return duration > 0 && duration <= 31 * 86400000 && Date.parse(until) <= Date.now();
});

export async function backfillSquarePickups({ from, until, cursor }: z.infer<typeof squareBackfill>) {
  if (!squareWorkEnabled()) throw new IntegrationError("The Square reconciliation queue is disabled.", 503);
  const { mode, location } = config();
  const body = { location_ids: [location], limit: 25, cursor, query: {
    filter: {
      date_time_filter: { created_at: { start_at: from, end_at: until } },
      fulfillment_filter: { fulfillment_types: ["PICKUP"] },
    },
    sort: { sort_field: "CREATED_AT", sort_order: "ASC" },
  } };
  const page = z.object({ orders: z.array(z.unknown()).default([]), cursor: z.string().optional() })
    .parse(await squareRequest("/v2/orders/search", body));
  if (page.cursor && page.cursor === cursor) throw new IntegrationError("Square backfill cursor did not advance.", 503);
  let queued = 0;
  for (const record of page.orders) {
    const parsed = z.object({ id: paymentId, location_id: z.literal(location),
      fulfillments: z.array(z.object({
        type: z.string(), pickup_details: z.object({ pickup_at: iso.optional() }).optional(),
      })),
    }).safeParse(record);
    if (parsed.success && parsed.data.fulfillments.some((item) =>
      item.type === "PICKUP" && item.pickup_details?.pickup_at && Date.parse(item.pickup_details.pickup_at) >= Date.now(),
    )) {
      if (await queueSquareWork(mode, "order", parsed.data.id, null, true) === "queued") queued++;
    }
  }
  return { queued, scanned: page.orders.length, cursor: page.cursor ?? null };
}

const payoutMoney = z.union([signedMoney, z.object({ amount: z.number().int(), currency_code: z.literal("USD") })]);
const payoutRecord = z.object({
  id: paymentId, location_id: paymentId, status: z.string().max(20), created_at: iso, updated_at: iso, amount_money: payoutMoney,
});
const payoutEntry = z.object({
  id: paymentId, payout_id: paymentId, effective_at: iso, type: z.string().max(50),
  gross_amount_money: payoutMoney, fee_amount_money: payoutMoney, net_amount_money: payoutMoney,
  type_charge_details: z.object({ payment_id: paymentId }).optional(),
  type_refund_details: z.object({ payment_id: paymentId, refund_id: paymentId }).optional(),
});
export const squarePayoutScan = z.object({
  action: z.literal("scan_payouts"),
  from: iso, until: iso, cursor: z.string().min(1).max(4096).optional(),
}).refine(({ from, until }) => {
  const range = Date.parse(until) - Date.parse(from);
  return range > 0 && range <= 7 * 86400000 && Date.parse(until) <= Date.now();
});

export async function scanSquarePayouts({ from, until, cursor }: z.infer<typeof squarePayoutScan>) {
  const { location, mode } = config();
  if (!bakeryFeatureEnabled("PAYOUTS") || mode !== "production" || bakeryDeploymentEnv() !== "production")
    throw new IntegrationError("Settlement import is unavailable.", 503);
  const query = new URLSearchParams({ location_id: location, begin_time: from, end_time: until, limit: "3" });
  if (cursor) query.set("cursor", cursor);
  const list = z.object({ payouts: z.array(payoutRecord).default([]), cursor: z.string().optional() })
    .parse(await squareRequest("/v2/payouts?" + query));
  if (cursor && list.cursor === cursor) throw new IntegrationError("Square settlement cursor did not advance.", 503);
  let imported = 0;
  const deadline = Date.now() + 38_000;
  for (const payout of list.payouts) {
    if (payout.location_id !== location) throw new IntegrationError("Settlement did not match the configured bakery location.", 409);
    const observed = new Set<string>();
    const entries = [];
    const request = new URLSearchParams({ limit: "100" });
    for (;;) {
      if (Date.now() + 8_000 >= deadline) throw new IntegrationError("Settlement import paused at the last completed page.", 503);
      const page = z.object({ payout_entries: z.array(payoutEntry).default([]), cursor: z.string().optional() })
        .parse(await squareRequest("/v2/payouts/" + payout.id + "/payout-entries?" + request));
      for (const entry of page.payout_entries) {
        if (entry.payout_id !== payout.id || observed.has(entry.id))
          throw new IntegrationError("Settlement entries could not be verified.", 409);
        observed.add(entry.id);
        entries.push({ id: entry.id, type: entry.type, at: entry.effective_at,
          gross: entry.gross_amount_money.amount, fee: entry.fee_amount_money.amount, net: entry.net_amount_money.amount,
          payment: entry.type_charge_details?.payment_id ?? entry.type_refund_details?.payment_id ?? null,
          refund: entry.type_refund_details?.refund_id ?? null });
      }
      if (!page.cursor) break;
      if (page.cursor === request.get("cursor")) throw new IntegrationError("Square settlement entry cursor did not advance.", 503);
      request.set("cursor", page.cursor);
    }
    if (await bakeryRpc<boolean>("bakery_sync_payout", { p_data: {
      id: payout.id, location, status: payout.status, createdAt: payout.created_at,
      updatedAt: payout.updated_at, amount: payout.amount_money.amount,
    }, p_entries: entries, p_complete: true })) imported++;
  }
  return { imported, cursor: list.cursor ?? null };
}

export function drainSquareWork(deadline = Date.now() + 35_000) {
  return runSquareWork(config().mode, deadline, ({ kind, reference }) =>
    kind === "payment" ? reconcilePayment(reference) : reconcileOrder(reference));
}

export async function reconcileSquare(options: { deadline?: number; automatic?: boolean } = {}) {
  if (!squareWorkEnabled()) return reconcilePayments(options);
  const deadline = options.deadline ?? Date.now() + 35_000;
  const { mode } = config();
  const recheck = await bakeryRpc<string[]>("bakery_square_pickup_recheck", { p_test: mode === "sandbox" });
  for (const id of recheck) await queueSquareWork(mode, "order", id, null, true);
  const sync = await Promise.allSettled([
    reconcilePayments({ ...options, deadline }),
    drainSquareWork(deadline),
  ]);
  for (const result of sync) if (result.status === "rejected") throw result.reason;
  return sync.reduce((total, result) => result.status === "fulfilled" ? total + result.value : total, 0);
}

export function verifySquareEvent(raw: string, signature: string, url: string, key: string) {
  const expected = createHmac("sha256", key).update(url).update(raw).digest("base64");
  return sameSecret(signature, expected);
}

export async function processSquareEvent(raw: string, signature: string) {
  const url = process.env.BAKERY_SQUARE_WEBHOOK_URL;
  const key = process.env.BAKERY_SQUARE_WEBHOOK_KEY;
  if (!url || !key) throw new IntegrationError("Square webhooks are not configured.", 503);
  if (!verifySquareEvent(raw, signature, url, key)) throw new IntegrationError("Invalid Square signature.", 401);
  const event = squareEvent.parse(JSON.parse(raw));
  if (squareWorkEnabled()) {
    const expectedMerchant = paymentId.safeParse(process.env.BAKERY_SQUARE_MERCHANT_ID);
    if (!expectedMerchant.success) throw new IntegrationError("Square webhook merchant is not configured.", 503);
    if (event.merchant_id !== expectedMerchant.data) return "ignored";
  }
  const object = event.data.object;
  let kind: SquareWorkKind = "payment";
  let id: string | undefined;
  switch (event.type) {
    case "payment.created":
    case "payment.updated":
      id = object?.payment?.id ?? event.data.id;
      break;
    case "refund.created":
    case "refund.updated":
      id = object?.refund?.payment_id;
      break;
    case "order.created":
    case "order.updated":
    case "order.fulfillment.updated":
      if (!squareWorkEnabled()) return "ignored";
      kind = "order";
      id = object?.order_created?.order_id ?? object?.order_updated?.order_id ?? object?.order_fulfillment_updated?.order_id
        ?? event.data.id;
      break;
    default:
      return "ignored";
  }
  const reference = paymentId.safeParse(id);
  if (!reference.success) throw new IntegrationError("Square record reference is missing.", 400);
  if (squareWorkEnabled()) return queueSquareWork(config().mode, kind, reference.data, event.event_id);

  const result = await reconcilePayment(reference.data, event.event_id);
  if (result === "unlinked") throw new IntegrationError("The storefront order has not been linked yet.", 503);
  return result;
}
