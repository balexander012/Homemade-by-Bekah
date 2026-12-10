import { afterEach, expect, it, vi } from "vitest";
import { POST } from "../app/api/bakery/worker/route";
import * as server from "../lib/bakery-server";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reconciles a missed Square pickup event from an authorized worker call without a dashboard session", async () => {
  for (const [key, value] of Object.entries({
    VERCEL_ENV: "preview",
    BAKERY_WORKER_TOKEN: "worker-fixture",
    BAKERY_SQUARE_MODE: "sandbox",
    BAKERY_SQUARE_ACCESS_TOKEN: "square-fixture",
    BAKERY_SQUARE_LOCATION_ID: "bakery",
    BAKERY_SQUARE_CHECKOUT_APP_ID: "fixture-checkout",
    BAKERY_ENABLE_SQUARE_WORK_QUEUE: "1",
    BAKERY_ENABLE_SQUARE_FINANCE: "0",
    BAKERY_ENABLE_CUSTOMER_EMAIL: "0",
    BAKERY_ENABLE_DURABLE_CONSENT: "0",
    BAKERY_ENABLE_MULTI_OWNER_ALERTS: "0",
    BAKERY_ENABLE_SMS_MARKETING: "0",
  })) vi.stubEnv(key, value);

  const amount = { amount: 1000, currency: "USD" };
  const updatedAt = new Date().toISOString();
  const pickupAt = new Date(Date.now() + 86400000).toISOString();
  const payment = { id: "payment-1", order_id: "order-1", location_id: "bakery", status: "COMPLETED",
    updated_at: updatedAt, amount_money: amount, application_details: { application_id: "fixture-checkout" } };
  const order = { id: "order-1", location_id: "bakery", state: "OPEN", total_money: amount,
    version: 3, updated_at: updatedAt, tenders: [{ payment_id: payment.id, amount_money: amount }],
    line_items: [{ uid: "cookies", name: "Traditional Cookie Box (6)", quantity: "1" }],
    fulfillments: [{ uid: "pickup", type: "PICKUP", state: "RESERVED",
      pickup_details: { pickup_at: pickupAt, recipient: { display_name: "Sandbox Buyer" } } }] };
  const provider = vi.fn(async (address: string) => {
    const url = new URL(address);
    expect(url.origin).toBe("https://connect.squareupsandbox.com");
    if (url.pathname === "/v2/payments") return Response.json({ payments: [payment] });
    if (url.pathname === "/v2/orders/search") return Response.json({ order_entries: [
      { order_id: order.id, location_id: order.location_id },
    ] });
    if (url.pathname === "/v2/orders/order-1") return Response.json({ order });
    throw new Error("Unexpected Square fixture request");
  });
  vi.stubGlobal("fetch", provider);
  let checkpoint: unknown = null;
  let projected = false;
  const rpc = vi.spyOn(server, "bakeryRpc").mockImplementation(async (name, args) => {
    switch (name) {
      case "bakery_square_pickup_recheck":
      case "bakery_pending_jobs": return [];
      case "bakery_claim_square_work":
      case "bakery_subscription_cleanup": return null;
      case "bakery_queue_square_work": return "queued";
      case "bakery_reconcile_checkpoint":
        if (args?.p_until) checkpoint = args.p_until;
        return checkpoint;
      case "bakery_sync_square_pickup": {
        const result = projected ? "replayed" : "applied";
        projected = true;
        return result;
      }
      default: throw new Error("Unexpected worker fixture RPC " + name);
    }
  });
  const run = (token: string) => POST(new Request("https://example.test/api/bakery/worker", {
    method: "POST", headers: { Authorization: "Bearer " + token },
  }));
  expect((await run("invalid")).status).toBe(401);
  expect(provider).not.toHaveBeenCalled();
  const first = await run("worker-fixture");
  expect(first.status).toBe(200);
  await expect(first.json()).resolves.toMatchObject({ reconciliation: 1 });
  expect(rpc).toHaveBeenCalledWith("bakery_sync_square_pickup", expect.objectContaining({
    p_event: null, p_data: expect.objectContaining({ test: true, squareOrderId: order.id }),
    p_fulfillment: expect.objectContaining({ pickup: pickupAt, state: "RESERVED", version: 3 }),
  }));
  expect(checkpoint).toEqual(expect.any(String));
  const replay = await run("worker-fixture");
  expect(replay.status).toBe(200);
  await expect(replay.json()).resolves.toMatchObject({ reconciliation: 0 });
});
