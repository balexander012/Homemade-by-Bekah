import { z } from "zod";
import { bakeryFailure, bakeryRpc, boundedBody, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { historyFilter, kitchenStep, type OrderHistoryDetail, type OrderHistoryRow } from "@/lib/bakery-order-history";
import { IntegrationError } from "@/lib/integration";

function enabled() {
  if (process.env.BAKERY_ENABLE_ORDER_HISTORY !== "1") throw new IntegrationError("Order history is unavailable.", 503);
}

export async function GET(request: Request) {
  try {
    enabled();
    await requireBakeryMember(request);
    const parameters = new URL(request.url).searchParams;
    if (parameters.has("id")) {
      const id = z.uuid().parse(parameters.get("id"));
      const result = await bakeryRpc<OrderHistoryDetail | null>("bakery_order_details", { p_id: id });
      if (!result) throw new IntegrationError("Order could not be found.", 404);
      return Response.json({ order: result }, { headers: privateHeaders });
    }
    const filter = historyFilter.parse(Object.fromEntries(parameters));
    const rows = await bakeryRpc<OrderHistoryRow[]>("bakery_order_history", { p_filter: filter });
    return Response.json({ orders: rows.slice(0, 25), more: rows.length > 25 }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    enabled();
    const actor = await requireBakeryMember(request);
    const data = kitchenStep.parse(JSON.parse(await boundedBody(request, 4096)));
    const saved = await bakeryRpc<boolean>("bakery_kitchen_order_step", {
      p_actor: actor, p_id: data.id, p_revision: data.revision, p_next: data.next,
    });
    if (!saved) throw new IntegrationError("This pickup changed. Refresh the order before updating it.", 409);
    return Response.json({ saved }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
