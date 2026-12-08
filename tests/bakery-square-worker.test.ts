import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "../app/api/bakery/square-worker/route";
import * as server from "../lib/bakery-server";
import { processSquareEvent } from "../lib/bakery-square";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reconciles a missed Square pickup event from an authorized worker call without a dashboard session", async () => {
  for (const [key, value] of Object.entries({
    VERCEL_ENV: "preview",
    BAKERY_SQUARE_RECONCILE_TOKEN: "worker-fixture",
    BAKERY_SQUARE_MODE: "sandbox",
    BAKERY_SQUARE_ACCESS_TOKEN: "square-fixture",
    BAKERY_SQUARE_LOCATION_ID: "bakery",
    BAKERY_SQUARE_CHECKOUT_APP_ID: "fixture-checkout",
    BAKERY_ENABLE_SQUARE_WORK_QUEUE: "1",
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
    if (url.pathname === "/v2/orders/order-1") return Response.json({ order });
    throw new Error("Unexpected Square fixture request");
  });
  vi.stubGlobal("fetch", provider);
  let checkpoint: unknown = null;
  let projected = false;
  const rpc = vi.spyOn(server, "bakeryRpc").mockImplementation(async (name, args) => {
    switch (name) {
      case "bakery_square_pickup_recheck": return [];
      case "bakery_claim_square_work": return null;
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
  const run = (token: string) => POST(new Request("https://example.test/api/bakery/square-worker", {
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

it("accepts only signed fulfillment events from the configured merchant into the queue", async () => {
  const url = "https://example.test/api/bakery/square";
  const key = "fixture-signature-key";
  for (const [name, value] of Object.entries({
    VERCEL_ENV: "preview",
    BAKERY_SQUARE_MODE: "sandbox",
    BAKERY_SQUARE_ACCESS_TOKEN: "square-fixture",
    BAKERY_SQUARE_LOCATION_ID: "bakery",
    BAKERY_ENABLE_SQUARE_WORK_QUEUE: "1",
    BAKERY_SQUARE_MERCHANT_ID: "test-merchant",
    BAKERY_SQUARE_WEBHOOK_URL: url,
    BAKERY_SQUARE_WEBHOOK_KEY: key,
  })) vi.stubEnv(name, value);
  const event = (merchantId: string) => JSON.stringify({
    event_id: "fulfillment-event", merchant_id: merchantId, type: "order.fulfillment.updated",
    data: { object: { order_fulfillment_updated: { order_id: "pickup-order" } } },
  });
  const sign = (body: string) => createHmac("sha256", key).update(url).update(body).digest("base64");
  const rpc = vi.spyOn(server, "bakeryRpc").mockResolvedValue("queued");
  await expect(processSquareEvent(event("test-merchant"), "invalid")).rejects.toMatchObject({ status: 401 });
  const unrelated = event("other-merchant");
  await expect(processSquareEvent(unrelated, sign(unrelated))).resolves.toBe("ignored");
  expect(rpc).not.toHaveBeenCalled();
  const signed = event("test-merchant");
  await expect(processSquareEvent(signed, sign(signed))).resolves.toBe("queued");
  expect(rpc).toHaveBeenCalledWith("bakery_queue_square_work", {
    p_environment: "sandbox", p_kind: "order", p_reference: "pickup-order",
    p_event: "fulfillment-event", p_recheck: false,
  });
});
