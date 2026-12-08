import { createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleBakeryAutomation } from "../supabase/functions/bakery-automation/index";
import * as directory from "../lib/bakery-server";
import * as square from "../lib/bakery-square";
import { bakeryFeatureEnabled } from "../lib/deployment-config";

const projectUrl = "https://dhmlvkplcfnvqbelovjb.supabase.co";
const functionUrl = projectUrl + "/functions/v1/bakery-automation/";
const action = (path: string, init: RequestInit = {}) =>
  new Request(functionUrl + path, { method: "POST", ...init });

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("BAKERY_DEPLOYMENT_ENV", "preview");
  vi.stubEnv("SUPABASE_URL", projectUrl);
  vi.stubEnv("BAKERY_PREVIEW_SUPABASE_ORIGIN", projectUrl);
  vi.stubEnv("BAKERY_ENABLE_SQUARE_WORK_QUEUE", "1");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("fits server feature flags in one binding while preserving explicit overrides", () => {
  const env = { BAKERY_ENABLED_FEATURES: " INVENTORY , ORDER_HISTORY,, ", BAKERY_ENABLE_ORDER_HISTORY: "0",
    BAKERY_ENABLE_SHARED_PICKUPS: "1" };
  expect(bakeryFeatureEnabled("INVENTORY", env)).toBe(true);
  expect(bakeryFeatureEnabled("ORDER_HISTORY", env)).toBe(false);
  expect(bakeryFeatureEnabled("SHARED_PICKUPS", env)).toBe(true);
  expect(bakeryFeatureEnabled("INVENTORY_COSTING", env)).toBe(false);
});

it("reconciles an existing reference on the Square-only Edge schema without a structured checkout lookup", async () => {
  vi.stubEnv("BAKERY_DEPLOYMENT_ENV", "production");
  vi.stubEnv("BAKERY_SQUARE_MODE", "production");
  vi.stubEnv("BAKERY_SQUARE_ACCESS_TOKEN", "fixture-square");
  vi.stubEnv("BAKERY_SQUARE_LOCATION_ID", "bakery");
  vi.stubEnv("DENO_DEPLOYMENT_ID", "fixture-edge");
  vi.stubEnv("BAKERY_AUTOMATION_CHECKOUT_SCHEMA", "legacy");
  const reference = "6f9deb0e-d15e-48c6-8e32-8c7dd6a2dd73";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ payment: {
    id: "old-payment", location_id: "bakery", reference_id: reference, status: "COMPLETED",
    updated_at: "2026-12-07T12:00:00Z", amount_money: { amount: 1000, currency: "USD" },
  } })));
  const rpc = vi.spyOn(directory, "bakeryRpc").mockResolvedValue("applied");
  await expect(square.reconcilePayment("old-payment")).resolves.toBe("applied");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("bakery_apply_payment", {
    p_id: reference, p_payment: expect.objectContaining({ status: "paid", amount: 1000 }), p_event: null,
  });
});

it("refuses a preview targeting the production database before calling Square", async () => {
  const reconcile = vi.spyOn(square, "reconcileSquare");
  vi.stubEnv("SUPABASE_URL", "https://zzvcpamwsoyfcimrevgf.supabase.co");
  vi.stubEnv("BAKERY_AUTOMATION_TOKEN", "fixture-worker");
  const result = await handleBakeryAutomation(action("reconcile", {
    headers: { authorization: "Bearer fixture-worker" },
  }));
  expect(result.status).toBe(503);
  expect(reconcile).not.toHaveBeenCalled();
});

it("runs scheduled Square reconciliation without relying on a signed-in browser or enabling notifications", async () => {
  vi.stubEnv("BAKERY_AUTOMATION_TOKEN", "fixture-worker");
  vi.stubEnv("BAKERY_AUTOMATION_NOTIFICATION_TOKEN", "fixture-notifications");
  vi.stubEnv("BAKERY_AUTOMATION_NOTIFICATIONS", "0");
  const reconcile = vi.spyOn(square, "reconcileSquare").mockResolvedValue(2);
  expect((await handleBakeryAutomation(action("reconcile"))).status).toBe(401);
  expect(reconcile).not.toHaveBeenCalled();
  const headers = { authorization: "Bearer fixture-worker" };
  const result = await handleBakeryAutomation(action("reconcile", { headers }));
  expect(result.status).toBe(200);
  await expect(result.json()).resolves.toEqual({ reconciliation: 2 });
  expect((await handleBakeryAutomation(action("notifications", { headers }))).status).toBe(401);
  expect((await handleBakeryAutomation(action("notifications", {
    headers: { authorization: "Bearer fixture-notifications" },
  }))).status).toBe(503);
  expect(reconcile).toHaveBeenCalledTimes(1);
});

it("durably queues signed Sandbox events and drains them after returning the receipt", async () => {
  vi.stubEnv("BAKERY_SQUARE_MODE", "sandbox");
  vi.stubEnv("BAKERY_SQUARE_ACCESS_TOKEN", "fixture-square");
  vi.stubEnv("BAKERY_SQUARE_LOCATION_ID", "bakery");
  vi.stubEnv("BAKERY_SQUARE_MERCHANT_ID", "test-merchant");
  vi.stubEnv("BAKERY_SQUARE_WEBHOOK_URL", functionUrl + "square-webhook");
  vi.stubEnv("BAKERY_SQUARE_WEBHOOK_KEY", "fixture-key");
  const rpc = vi.spyOn(directory, "bakeryRpc").mockResolvedValue("queued");
  const drain = vi.spyOn(square, "drainSquareWork").mockResolvedValue(1);
  const scheduled = vi.fn();
  const body = JSON.stringify({ event_id: "fixture-event", merchant_id: "test-merchant", type: "payment.updated",
    data: { object: { payment: { id: "fixture-payment" } } } });
  const bad = await handleBakeryAutomation(action("square-webhook", { body }), scheduled);
  expect(bad.status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();

  const signature = createHmac("sha256", "fixture-key").update(functionUrl + "square-webhook").update(body).digest("base64");
  const good = await handleBakeryAutomation(action("square-webhook", {
    body, headers: { "x-square-hmacsha256-signature": signature },
  }), scheduled);
  expect(good.status).toBe(200);
  await expect(good.json()).resolves.toEqual({ result: "queued" });
  expect(rpc).toHaveBeenCalledWith("bakery_queue_square_work", {
    p_environment: "sandbox", p_kind: "payment", p_reference: "fixture-payment",
    p_event: "fixture-event", p_recheck: false,
  });
  expect(drain).toHaveBeenCalledOnce();
  expect(scheduled).toHaveBeenCalledOnce();
});
