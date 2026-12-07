import { z } from "zod";
import { authenticate, IntegrationError } from "@/lib/integration";
import { bakeryFailure, bakeryRpc, bakeryWorkspace, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { pushEndpoint, pushSubscription } from "@/lib/bakery-push";

export async function POST(request: Request) {
  try {
    const context = await authenticate(request, false);
    if (!context.workspaces.some(({ id }) => id === bakeryWorkspace()) || context.userId !== process.env.BAKERY_ORDER_ALERT_USER_ID)
      throw new IntegrationError("Order alerts are available to the configured bakery owner.", 403);
    const body = z.discriminatedUnion("action", [
      z.object({ action: z.literal("enable"), subscription: pushSubscription }),
      z.object({ action: z.literal("disable"), subscription: z.object({ endpoint: pushEndpoint }) }),
    ]).parse(JSON.parse(await boundedBody(request, 4096)));
    await bakeryRpc("bakery_push_device", { p_actor: context.userId, p_subscription: body.subscription, p_remove: body.action === "disable" });
    return Response.json({ active: body.action === "enable" }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
