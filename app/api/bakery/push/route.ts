import { z } from "zod";
import { authenticate, IntegrationError } from "@/lib/integration";
import { bakeryFailure, bakeryRpc, bakeryWorkspace, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { alertOwners, multiOwnerAlerts, ownerAlertEvents } from "@/lib/bakery-owner-alerts";
import { pushEndpoint, pushSubscription } from "@/lib/bakery-push";

async function owner(request: Request) {
  const context = await authenticate(request, false);
  if (!context.workspaces.some(({ id }) => id === bakeryWorkspace()) || !alertOwners().includes(context.userId))
    throw new IntegrationError("Order alerts are available to configured bakery owners.", 403);
  return context.userId;
}

export async function GET(request: Request) {
  try {
    const actor = await owner(request);
    if (!multiOwnerAlerts()) return Response.json({ preferences: null }, { headers: privateHeaders });
    const preferences = await bakeryRpc<string[]>("bakery_owner_alert_preferences", { p_actor: actor, p_events: null });
    return Response.json({ preferences }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
export async function POST(request: Request) {
  try {
    const actor = await owner(request);
    const body = z.discriminatedUnion("action", [
      z.object({ action: z.literal("preferences"), events: z.array(z.enum(ownerAlertEvents)).max(3) }),
      z.object({ action: z.literal("enable"), subscription: pushSubscription }),
      z.object({ action: z.literal("disable"), subscription: z.object({ endpoint: pushEndpoint }) }),
    ]).parse(JSON.parse(await boundedBody(request, 4096)));
    if (body.action === "preferences") {
      if (!multiOwnerAlerts()) throw new IntegrationError("Individual alert preferences are unavailable.", 503);
      const preferences = await bakeryRpc<string[]>("bakery_owner_alert_preferences", { p_actor: actor, p_events: [...new Set(body.events)] });
      return Response.json({ preferences }, { headers: privateHeaders });
    }
    await bakeryRpc("bakery_push_device", { p_actor: actor, p_subscription: body.subscription, p_remove: body.action === "disable" });
    return Response.json({ active: body.action === "enable" }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
