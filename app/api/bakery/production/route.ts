import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { bakeryFailure, bakeryRpc, boundedBody, canViewMaterialCosts, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { productionAction, productionSupplies, type ProductionRequirement } from "@/lib/bakery-production";
import { recipeSchema } from "@/lib/domain";
import { testedProductionRecipe } from "@/lib/bakery-orders";
import type { InventorySnapshot } from "@/lib/bakery-inventory";
import { IntegrationError } from "@/lib/integration";
import { z } from "zod";

const recipeBundle = z.object({ recipe: recipeSchema, versions: z.array(z.object({ id: z.uuid(), document: recipeSchema })) });

function enabled() {
  if (!bakeryFeatureEnabled("PRODUCTION_BATCHES")) throw new IntegrationError("Production batches are unavailable.", 503);
}
async function respond(actor: string) {
  const requirements = await bakeryRpc<ProductionRequirement[]>(canViewMaterialCosts(actor)
    ? "bakery_costed_production_snapshot" : "bakery_production_snapshot");
  return Response.json({ requirements }, { headers: privateHeaders });
}
export async function GET(request: Request) {
  try {
    enabled();
    return await respond(await requireBakeryMember(request));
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
        bakeryRpc<unknown>("bakery_production_recipe_bundle", { p_id: data.requirement }),
        bakeryRpc<InventorySnapshot>("bakery_inventory_snapshot"),
      ]);
      const parsed = recipeBundle.safeParse(raw);
      if (!parsed.success || !testedProductionRecipe(parsed.data.recipe))
        throw new IntegrationError("Choose an approved, tested recipe with an exact yield.", 409);
      const { recipe, versions } = parsed.data;
      const linked = new Map(versions.map(({ id, document }) => [id, document]));
      await bakeryRpc("bakery_plan_batch", {
        p_actor: actor, p_id: id, p_data: { ...data, ...productionSupplies(recipe, data.target, inventory, linked) },
      });
    } else if (input.action === "review") {
      await bakeryRpc("bakery_review_production", { p_actor: actor, p_id: input.id, p_revision: input.revision });
    } else {
      const { id, revision, ...data } = input;
      await bakeryRpc("bakery_change_batch", { p_actor: actor, p_id: id, p_revision: revision, p_data: data });
    }
    return await respond(actor);
  } catch (error) { return bakeryFailure(error); }
}
