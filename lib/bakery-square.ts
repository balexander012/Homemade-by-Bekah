import { createHmac } from "node:crypto";
import { z } from "zod";
import { IntegrationError } from "./integration";
import { bakeryRpc, sameSecret } from "./bakery-server";

const paymentId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const money = z.object({ amount: z.number().int().nonnegative(), currency: z.literal("USD") });
const squarePayment = z.object({
  id: paymentId, location_id: z.string(), reference_id: z.string().optional(),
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
  return { token, location, origin: mode === "sandbox" ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com" };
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

async function apply(payment: SquarePayment, event?: string, expected?: string) {
  const snapshot = paymentSnapshot(payment, config().location, expected);
  if (!snapshot) {
    if (expected) throw new IntegrationError("This Square payment is not linked to this checkout reference and location.", 409);
    return "ignored";
  }
  return bakeryRpc<string>("bakery_apply_payment", { p_id: snapshot.reference, p_payment: snapshot.data, p_event: event ?? null });
}

export async function reconcilePayment(id: string, event?: string, reference?: string) {
  const data = z.object({ payment: squarePayment }).parse(await squareGet("/v2/payments/" + paymentId.parse(id)));
  return apply(data.payment, event, reference);
}

export async function reconcilePayments(deadline = Date.now() + 35_000) {
  // Store progress only after processing every page. Overlap catches eventual
  // consistency; payment versions and IDs make replay safe.
  const checkpoint = await bakeryRpc<string | null>("bakery_reconcile_checkpoint", { p_until: null });
  const until = new Date().toISOString();
  const from = new Date((checkpoint ? Date.parse(checkpoint) : Date.now() - 7 * 86400000) - 3600000).toISOString();
  const query = new URLSearchParams({ location_id: config().location, updated_at_begin_time: from, updated_at_end_time: until });
  let applied = 0;
  for (;;) {
    if (Date.now() > deadline) throw new IntegrationError("Square reconciliation will resume from its last checkpoint.", 503);
    const page = z.object({ payments: z.array(z.unknown()).default([]), cursor: z.string().optional() })
      .parse(await squareGet("/v2/payments?" + query));
    for (const candidate of page.payments) {
      const identity = z.object({ reference_id: z.uuid(), location_id: z.string() }).safeParse(candidate);
      if (!identity.success || identity.data.location_id !== config().location) continue;
      const result = await apply(squarePayment.parse(candidate));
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
