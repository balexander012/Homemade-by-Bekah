import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { checkoutAction } from "@/lib/bakery-orders";
import { authorizeServer, bakeryFailure, bakeryRpc, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { beginSquareCheckout, reconcilePayment, structuredSquareEnvironment } from "@/lib/bakery-square";
import { IntegrationError } from "@/lib/integration";

export async function POST(request: Request) {
  try {
    authorizeServer(request, process.env.BAKERY_CHECKOUT_SERVER_TOKEN);
    const checkout = checkoutAction.parse(JSON.parse(await boundedBody(request)));
    if ((checkout.action === "reserve" || checkout.action === "begin" || checkout.action === "begin_square") && !bakeryFeatureEnabled("ORDER_WINDOWS"))
      throw new IntegrationError("The live ordering controls are disabled.", 503);
    const structured = bakeryFeatureEnabled("STRUCTURED_CHECKOUT");
    if ((checkout.action === "catalog" || checkout.action === "begin_square" || checkout.action === "reserve" && checkout.selections) &&
      (!structured || !bakeryFeatureEnabled("ORDER_WINDOWS")))
      throw new IntegrationError("Structured checkout is unavailable.", 503);
    let result: unknown;
    switch (checkout.action) {
      case "catalog":
        structuredSquareEnvironment();
        result = await bakeryRpc("bakery_public_checkout_catalog");
        break;
      case "reserve": {
        const { action, id, windowId, ...order } = checkout;
        result = await bakeryRpc(order.selections ? "bakery_reserve_structured" : "bakery_reserve", { p_id: id, p_window: windowId, p_data: order.selections ? { ...order, test: structuredSquareEnvironment() === "sandbox" } : order });
        break;
      }
      case "begin_square":
        result = await beginSquareCheckout(checkout.id, checkout.squareOrderId);
        break;
      case "bound_status":
        result = await bakeryRpc("bakery_square_checkout_status", { p_id: checkout.id }) ?? { state: "missing" };
        break;
      case "begin":
        result = await bakeryRpc("bakery_begin_payment", { p_id: checkout.id });
        break;
      case "register": {
        const { action, id, ...order } = checkout;
        await bakeryRpc("bakery_register_order", { p_id: id, p_data: order });
        result = "registered";
        break;
      }
      case "cancel_fulfillment":
        await bakeryRpc("bakery_cancel_fulfillment", { p_id: checkout.id });
        result = "cancelled";
        break;
      case "reconcile":
        result = await reconcilePayment(checkout.paymentId, undefined, checkout.id);
        break;
    }
    return Response.json({ result }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
