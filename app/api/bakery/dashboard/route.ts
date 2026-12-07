import { z } from "zod";
import { authenticate, IntegrationError } from "@/lib/integration";
import { dashboardAction, type Dashboard, type SandboxPickup } from "@/lib/bakery-orders";
import { bakeryFailure, bakeryRpc, bakeryWorkspace, boundedBody, liveAvailability, privateHeaders } from "@/lib/bakery-server";

import { reconcilePayments } from "@/lib/bakery-square";

function sandboxEnabled() {
  return process.env.VERCEL_ENV === "preview" && process.env.BAKERY_SHOW_SANDBOX_PICKUPS === "1" &&
    process.env.BAKERY_SQUARE_MODE === "sandbox";
}

function productionSyncEnabled() {
  return process.env.VERCEL_ENV === "production" && process.env.BAKERY_ENABLE_SQUARE_SYNC === "1" &&
    process.env.BAKERY_SQUARE_MODE === "production";
}

export const maxDuration = 60;

async function dashboard() {
  const [data, availability, sandboxPickups] = await Promise.all([
    bakeryRpc<Dashboard>("bakery_snapshot"), liveAvailability(),
    sandboxEnabled() ? bakeryRpc<SandboxPickup[]>("bakery_sandbox_pickups") : null,
  ]);
  return Response.json({ data, availability, sandboxPickups, canSyncSquare: productionSyncEnabled() }, { headers: privateHeaders });
}

async function member(request: Request) {
  const context = await authenticate(request, false);
  const workspace = bakeryWorkspace();
  if (request.headers.get("x-bakery-workspace") !== workspace || !context.workspaces.some(({ id }) => id === workspace))
    throw new IntegrationError("Open the bakery workspace to manage paid orders.", 403);
  return context.userId;
}

export async function GET(request: Request) {
  try {
    await member(request);
    return await dashboard();
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await member(request);
    const input = dashboardAction.parse(JSON.parse(await boundedBody(request)));
    if (input.action === "sync_sandbox_pickups") {
      if (!sandboxEnabled()) throw new IntegrationError("Sandbox pickup sync is available only on the staging preview.", 403);
      await reconcilePayments();
      return await dashboard();
    }
    if (input.action === "sync_square_pickups") {
      if (!productionSyncEnabled()) throw new IntegrationError("Live Square pickup sync is disabled.", 403);
      await reconcilePayments({ automatic: input.automatic });
      return await dashboard();
    }
    if (input.action === "map_pickup_line") {
      await bakeryRpc("bakery_map_pickup_line", { p_actor: actor, p_order: input.orderId, p_line: input.lineId, p_mapping: input.mapping });
      return await dashboard();
    }
    const { action, ...data } = input;
    if ((action === "open" || action === "notify") && process.env.BAKERY_ENABLE_ORDER_WINDOWS !== "1")
      throw new IntegrationError("Connect the storefront checkout before opening orders here.", 409);
    if (action === "notify" && process.env.BAKERY_ENABLE_BROADCASTS !== "1")
      throw new IntegrationError("Customer email is not set up. You can open orders without email.", 409);
    if ("opensAt" in data && Date.parse(data.opensAt) >= Date.parse(data.closesAt)) throw new z.ZodError([]);
    await bakeryRpc("bakery_manage", { p_actor: actor, p_action: action, p_data: data });
    return await dashboard();
  } catch (error) { return bakeryFailure(error); }
}
