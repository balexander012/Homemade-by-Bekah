import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { IntegrationError } from "./integration";
import { bakeryRpc, sameSecret } from "./bakery-server";

const paymentId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const money = z.object({ amount: z.number().int().nonnegative(), currency: z.literal("USD") });
const squarePayment = z.object({
  id: paymentId, location_id: z.string(), reference_id: z.string().optional(), order_id: paymentId.optional(),
  application_details: z.object({ application_id: z.string().optional() }).optional(),
  updated_at: z.iso.datetime({ offset: true }), status: z.enum(["COMPLETED", "APPROVED", "PENDING", "FAILED", "CANCELED"]),
  amount_money: money, refunded_money: money.optional(),
});
type SquarePayment = z.infer<typeof squarePayment>;
const squareEvent = z.object({
  event_id: z.string().min(1).max(100), type: z.string(),
  data: z.object({ id: z.string().optional(), object: z.object({ payment: z.object({ id: paymentId }).optional(),
    refund: z.object({ payment_id: paymentId }).optional() }).optional() }),
});

function config() {
  const mode = process.env.BAKERY_SQUARE_MODE;
  const token = process.env.BAKERY_SQUARE_ACCESS_TOKEN;
  const location = process.env.BAKERY_SQUARE_LOCATION_ID;
  if (!token || !location || (mode !== "sandbox" && mode !== "production"))
    throw new IntegrationError("Square reconciliation is not configured.", 503);
  if (process.env.VERCEL_ENV === "preview" && mode !== "sandbox")
    throw new IntegrationError("Preview can only reconcile Square Sandbox orders.", 503);
  return { token, location, mode, origin: mode === "sandbox" ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com" };
}

async function squareGet(path: string) {
  const { token, origin } = config();
  const response = await fetch(origin + path, {
    headers: { Authorization: "Bearer " + token, "Square-Version": "2026-11-18" },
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

const placedOrder = z.object({
  id: paymentId, location_id: z.string(), total_money: money,
  line_items: z.array(z.object({
    uid: paymentId, name: z.string().trim().min(1).max(200), note: z.string().trim().max(1000).optional(),
    quantity: z.string().regex(/^[1-9][0-9]{0,3}$/),
  })).min(1).max(50),
  fulfillments: z.array(z.object({
    type: z.string(),
    pickup_details: z.object({
      pickup_at: z.iso.datetime({ offset: true }),
      recipient: z.object({ display_name: z.string().trim().min(1).max(120),
        email_address: z.email().max(254).optional() }),
    }).optional(),
  })).length(1),
  tenders: z.array(z.object({ payment_id: paymentId, amount_money: money })).length(1),
});

function eligibleCheckout(payment: SquarePayment, location: string, application?: string) {
  return Boolean(application && payment.application_details?.application_id === application &&
    payment.location_id === location && payment.order_id && !payment.reference_id && payment.status === "COMPLETED");
}

export function linkedPickup(payment: SquarePayment, rawOrder: unknown, location: string, application: string, test: boolean) {
  if (!eligibleCheckout(payment, location, application)) return null;
  const parsed = placedOrder.safeParse(rawOrder);
  if (!parsed.success) return null;
  const order = parsed.data;
  const fulfillment = order.fulfillments[0];
  if (order.id !== payment.order_id || order.location_id !== location || order.total_money.amount !== payment.amount_money.amount ||
      order.tenders[0].payment_id !== payment.id || order.tenders[0].amount_money.amount !== payment.amount_money.amount ||
      fulfillment.type !== "PICKUP" || !fulfillment.pickup_details ||
      new Set(order.line_items.map((item) => item.uid)).size !== order.line_items.length) return null;
  const pickup = fulfillment.pickup_details;
  const digest = createHash("sha256").update(JSON.stringify([location, order.id])).digest("hex");
  const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  return { id, order: {
    squareOrderId: order.id, buyer: pickup.recipient.display_name, email: pickup.recipient.email_address ?? null,
    pickup: pickup.pickup_at, amount: payment.amount_money.amount, test,
    items: order.line_items.map((item) => ({
      id: item.uid, label: item.note ? item.name + " · " + item.note : item.name,
      quantity: Number(item.quantity), mapping: null,
    })),
  } };
}

async function apply(payment: SquarePayment, event?: string, expected?: string) {
  const { location, mode } = config();
  const snapshot = paymentSnapshot(payment, location, expected);
  if (snapshot) return bakeryRpc<string>("bakery_apply_payment", {
    p_id: snapshot.reference, p_payment: snapshot.data, p_event: event ?? null,
  });
  if (expected) throw new IntegrationError("This Square payment is not linked to this checkout reference and location.", 409);
  const app = process.env.BAKERY_SQUARE_CHECKOUT_APP_ID;
  if (!app || !eligibleCheckout(payment, location, app)) return "ignored";
  const { order } = z.object({ order: z.unknown() }).parse(await squareGet("/v2/orders/" + payment.order_id));
  const linked = linkedPickup(payment, order, location, app, mode === "sandbox");
  if (!linked) return "unlinked";
  const canonical = paymentSnapshot({ ...payment, reference_id: linked.id }, location)!;
  return bakeryRpc<string>("bakery_import_square_pickup", {
    p_id: linked.id, p_data: linked.order, p_payment: canonical.data, p_event: event ?? null,
  });
}

export async function reconcilePayment(id: string, event?: string, reference?: string) {
  const data = z.object({ payment: squarePayment }).parse(await squareGet("/v2/payments/" + paymentId.parse(id)));
  return apply(data.payment, event, reference);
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
  const query = new URLSearchParams({ location_id: config().location, updated_at_begin_time: from, updated_at_end_time: until });
  let applied = 0;
  for (;;) {
    if (Date.now() > deadline) throw new IntegrationError("Square reconciliation will resume from its last checkpoint.", 503);
    const page = z.object({ payments: z.array(z.unknown()).default([]), cursor: z.string().optional() })
      .parse(await squareGet("/v2/payments?" + query));
    for (const candidate of page.payments) {
      const payment = squarePayment.safeParse(candidate);
      if (!payment.success || payment.data.location_id !== config().location) continue;
      const result = await apply(payment.data);
      if (result === "unlinked" && !payment.data.reference_id)
        throw new IntegrationError("A paid checkout order needs reconciliation before advancing the checkpoint.", 503);
      if (result === "applied") applied++;
    }
    if (!page.cursor) break;
    if (query.get("cursor") === page.cursor) throw new IntegrationError("Square pagination did not advance.", 503);
    query.set("cursor", page.cursor);
  }
  await bakeryRpc("bakery_reconcile_checkpoint", { p_until: until });
  return applied;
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
  if (!/^(payment|refund)\.(created|updated)$/.test(event.type)) return "ignored";
  const object = event.data.object;
  const id = event.type.startsWith("refund.") ? object?.refund?.payment_id : object?.payment?.id ?? event.data.id;
  if (!id) throw new IntegrationError("Square payment reference is missing.", 400);
  const result = await reconcilePayment(id, event.event_id);
  if (result === "unlinked") throw new IntegrationError("The storefront order has not been linked yet.", 503);
  return result;
}
