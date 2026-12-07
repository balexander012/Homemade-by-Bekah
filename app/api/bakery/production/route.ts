import { bakeryFailure, bakeryRpc, boundedBody, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { productionAction, productionSupplies, type ProductionRequirement } from "@/lib/bakery-production";
import { recipeSchema, canBake } from "@/lib/domain";
import type { InventorySnapshot } from "@/lib/bakery-inventory";
import { IntegrationError } from "@/lib/integration";

function enabled() {
  if (process.env.BAKERY_ENABLE_PRODUCTION_BATCHES !== "1") throw new IntegrationError("Production batches are unavailable.", 503);
}
async function respond() {
  const requirements = await bakeryRpc<ProductionRequirement[]>("bakery_production_snapshot");
  return Response.json({ requirements }, { headers: privateHeaders });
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
    const input = productionAction.parse(JSON.parse(await boundedBody(request, 8192)));
    if (input.action === "plan") {
      const { id, ...data } = input;
      const [raw, inventory] = await Promise.all([
        bakeryRpc<unknown>("bakery_production_recipe", { p_id: data.requirement }),
        bakeryRpc<InventorySnapshot>("bakery_inventory_snapshot"),
      ]);
      const recipe = recipeSchema.safeParse(raw);
      if (!recipe.success || !canBake(recipe.data) || !["Ready for Testing", "Tested"].includes(recipe.data.status) ||
          (recipe.data.yieldHigh !== undefined && recipe.data.yieldHigh !== recipe.data.yieldLow))
        throw new IntegrationError("Choose an approved recipe with an exact yield.", 409);
      await bakeryRpc("bakery_plan_batch", {
        p_actor: actor, p_id: id, p_data: { ...data, ...productionSupplies(recipe.data, data.target, inventory) },
      });
    } else {
      const { id, revision, ...data } = input;
      await bakeryRpc("bakery_change_batch", { p_actor: actor, p_id: id, p_revision: revision, p_data: data });
    }
    return await respond();
  } catch (error) { return bakeryFailure(error); }
}
