import { bakeryFailure, bakeryRpc, boundedBody, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { inventoryAction, type InventorySnapshot } from "@/lib/bakery-inventory";
import { IntegrationError } from "@/lib/integration";

function enabled() {
  if (process.env.BAKERY_ENABLE_INVENTORY !== "1") throw new IntegrationError("Ingredient and supply inventory is unavailable.", 503);
}

async function respond() {
  return Response.json(await bakeryRpc<InventorySnapshot>("bakery_inventory_snapshot"), { headers: privateHeaders });
}

export async function GET(request: Request) {
  try {
    enabled();
    await requireBakeryMember(request);
    return await respond();
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    enabled();
    const actor = await requireBakeryMember(request);
    const input = inventoryAction.parse(JSON.parse(await boundedBody(request, 8192)));
    if (input.action === "create") {
      const { id, ...data } = input;
      await bakeryRpc("bakery_add_inventory_item", { p_actor: actor, p_id: id, p_data: data });
    } else if (input.action === "conversion") {
      const { item, ...data } = input;
      await bakeryRpc("bakery_add_inventory_conversion", { p_actor: actor, p_item: item, p_data: data });
    } else {
      const { id, item, revision, ...data } = input;
      await bakeryRpc("bakery_move_inventory", { p_actor: actor, p_id: id, p_item: item, p_revision: revision, p_data: data });
    }
    return await respond();
  } catch (error) { return bakeryFailure(error); }
}
