import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { bakeryFailure, bakeryRpc, boundedBody, packingEnabled, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { inventoryAction, type InventorySnapshot, type ShoppingItem } from "@/lib/bakery-inventory";
import type { Dashboard } from "@/lib/bakery-orders";
import { IntegrationError } from "@/lib/integration";

function enabled() {
  if (!bakeryFeatureEnabled("INVENTORY")) throw new IntegrationError("Ingredient and supply inventory is unavailable.", 503);
}

async function respond() {
  const production = bakeryFeatureEnabled("PRODUCTION_BATCHES");
  const packing = packingEnabled();
  const shopping = bakeryFeatureEnabled("SHOPPING_LIST");
  if (!production && !packing) {
    const [inventory, demand, shoppingList] = await Promise.all([
      bakeryRpc<InventorySnapshot>("bakery_inventory_snapshot"),
      bakeryRpc<Dashboard>("bakery_snapshot"),
      shopping ? bakeryRpc<ShoppingItem[]>("bakery_shopping_items") : null,
    ]);
    return Response.json({ ...inventory, demand, shopping: shoppingList }, { headers: privateHeaders });
  }
  const inventory = await bakeryRpc<InventorySnapshot>("bakery_inventory_demand", {
    p_show_production: production,
    p_show_packing: packing,
    p_show_shopping: shopping,
  });
  return Response.json(inventory, { headers: privateHeaders });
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
    if (input.action === "shopping_add" || input.action === "shopping_step") {
      if (!bakeryFeatureEnabled("SHOPPING_LIST")) throw new IntegrationError("Shopping list changes are unavailable.", 503);
      if (input.action === "shopping_add") {
        const { id, ...data } = input;
        await bakeryRpc("bakery_save_shopping_item", { p_actor: actor, p_id: id, p_data: data });
      } else {
        const { id, revision, ...data } = input;
        await bakeryRpc("bakery_update_shopping_item", { p_actor: actor, p_id: id, p_revision: revision, p_data: data });
      }
    } else if (input.action === "create") {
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
