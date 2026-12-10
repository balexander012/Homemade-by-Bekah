import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { z } from "zod";
import { bakeryFailure, bakeryRpc, boundedBody, canManageCustomers, canViewMaterialCosts, packingEnabled, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { historyFilter, kitchenStep, manualOrderAction, type ManualPickupWindow, type OrderHistoryDetail, type OrderHistoryRow } from "@/lib/bakery-order-history";
import { IntegrationError } from "@/lib/integration";
import type { OrderMaterialCost } from "@/lib/bakery-finance";

function enabled() {
  if (!bakeryFeatureEnabled("ORDER_HISTORY")) throw new IntegrationError("Order history is unavailable.", 503);
}

export async function GET(request: Request) {
  try {
    enabled();
    const actor = await requireBakeryMember(request);
    const parameters = new URL(request.url).searchParams;
    if (parameters.has("manualPickups")) {
      if (!bakeryFeatureEnabled("MANUAL_ORDERS") || !bakeryFeatureEnabled("SHARED_PICKUPS"))
        return Response.json({ windows: [], enabled: false }, { headers: privateHeaders });
      const windows = await bakeryRpc<ManualPickupWindow[]>("bakery_manual_pickup_choices");
      return Response.json({ windows, enabled: true }, { headers: privateHeaders });
    }
    if (parameters.has("id")) {
      const id = z.uuid().parse(parameters.get("id"));
      const [result, materialCost] = await Promise.all([
        bakeryRpc<OrderHistoryDetail | null>(packingEnabled() ? "bakery_packing_order_details" : "bakery_order_details", { p_id: id }),
        canViewMaterialCosts(actor) ? bakeryRpc<OrderMaterialCost | null>("bakery_finance_order_materials", { p_id: id }) : null,
      ]);
      if (!result) throw new IntegrationError("Order could not be found.", 404);
      return Response.json({ order: { ...result, materialCost } }, { headers: privateHeaders });
    }
    const filter = historyFilter.parse(Object.fromEntries(parameters));
    const rows = await bakeryRpc<OrderHistoryRow[]>("bakery_order_history", { p_filter: filter });
    return Response.json({ orders: rows.slice(0, 25), more: rows.length > 25, manualEnabled: bakeryFeatureEnabled("MANUAL_ORDERS"), customersEnabled: canManageCustomers(actor) }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    enabled();
    const actor = await requireBakeryMember(request);
    const raw = JSON.parse(await boundedBody(request, 16384));
    if (raw?.action) {
      if (!bakeryFeatureEnabled("MANUAL_ORDERS")) throw new IntegrationError("Manual orders are unavailable.", 503);
      const data = manualOrderAction.parse(raw);
      if (!bakeryFeatureEnabled("SHARED_PICKUPS") &&
        ((data.action === "create_manual" && data.windowId) || (data.action === "reschedule" && data.windowId !== undefined)))
        throw new IntegrationError("Shared pickup capacity is unavailable.", 503);
      if (data.action === "create_manual") {
        const { action, id, ...details } = data;
        const orderId = await bakeryRpc<string>("bakery_create_manual_order", { p_actor: actor, p_id: id, p_data: details });
        return Response.json({ id: orderId }, { headers: privateHeaders });
      }
      const { action, id, revision, ...update } = data;
      const saved = await bakeryRpc<boolean>("bakery_change_manual_order", {
        p_actor: actor, p_id: id, p_revision: revision, p_action: action, p_data: update,
      });
      if (!saved) throw new IntegrationError("This order changed. Refresh it before saving.", 409);
      return Response.json({ id }, { headers: privateHeaders });
    }
    const data = kitchenStep.parse(raw);
    const saved = await bakeryRpc<boolean>("bakery_kitchen_order_step", {
      p_actor: actor, p_id: data.id, p_revision: data.revision, p_next: data.next,
    });
    if (!saved) throw new IntegrationError("This pickup changed. Refresh the order before updating it.", 409);
    return Response.json({ saved }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
