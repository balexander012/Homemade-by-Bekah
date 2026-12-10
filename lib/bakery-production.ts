import Decimal from "decimal.js";
import { z } from "zod";
import type { InventorySnapshot } from "./bakery-inventory";
import type { BatchMaterialCost } from "./bakery-finance";
import { addDays, easternDate, recipeInputs, type Recipe, type Version } from "./domain";
import { productionProgress, testedProductionRecipe, type ProductionBatchProgress } from "./bakery-orders";

const revision = z.number().int().min(0);
const id = z.uuid();
const units = z.number().int().min(0).max(100000);
export const productionAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("plan"), id, requirement: id, revision, target: units.min(1), day: z.iso.date() }),
  z.object({ action: z.literal("review"), id, revision }),
  z.object({ action: z.literal("move"), id, revision, day: z.iso.date() }),
  z.object({ action: z.enum(["start", "cancel"]), id, revision }),
  z.object({ action: z.literal("record_usage"), id, revision, usage: z.record(id, z.number().min(0).max(100_000_000)) }),
  z.object({ action: z.literal("complete"), id, revision, actual: units, waste: units }),
]);
export type ProductionAction = z.infer<typeof productionAction>;

export type ProductionBatch = ProductionBatchProgress & {
  scheduled_locked: boolean; revision: number; unknown_supplies: string[];
  material_cost?: BatchMaterialCost;
  allocations: { item: string; name: string; unit: string; reserved: number; consumed: number }[];
};
export type ProductionRequirement = {
  id: string; order_id: string; line_id: string; version_id: string; pickup_at: string;
  units_required: number; needs_review: boolean; revision: number; batches: ProductionBatch[];
};
export function productionSchedule(requirements: ProductionRequirement[], versions: Version[]) {
  const byVersion = new Map(versions.map(({ id, document }) => [id, document]));
  return requirements.map((requirement) => {
    const pickupDay = easternDate(new Date(requirement.pickup_at));
    const recipe = byVersion.get(requirement.version_id);
    const valid = Boolean(recipe && testedProductionRecipe(recipe));
    const progress = productionProgress(requirement.units_required, requirement.batches);
    const pending = requirement.batches.filter((batch) =>
      (batch.status === "planned" || batch.status === "active") && !batch.usage_recorded_at);
    const prep = new Map<string, { day: string; title: string }>();
    if (recipe && valid && !requirement.needs_review) {
      const dates = pending.map((batch) => ({ day: batch.scheduled_on, target: batch.target }));
      if (progress.unplanned > 0) dates.push({ day: pickupDay, target: progress.unplanned });
      for (const { day, target } of dates) {
        for (const task of recipe.prep) {
          const prepDay = addDays(day, -task.daysBefore);
          prep.set(JSON.stringify([prepDay, task.title]), { day: prepDay, title: task.title });
        }
        for (const { recipe: component, lead } of recipeInputs(recipe, { target }, byVersion).components.values()) {
          for (const task of component.prep) {
            const prepDay = addDays(day, -(lead + task.daysBefore));
            const title = `${task.title} · ${component.name}`;
            prep.set(JSON.stringify([prepDay, title]), { day: prepDay, title });
          }
        }
      }
    }
    return { requirement, pickupDay, prep: [...prep.values()].sort((a, b) => a.day.localeCompare(b.day)),
      recipe, canPlan: valid, remaining: progress.unplanned };
  });
}

export function productionSupplies(recipe: Recipe, target: number, inventory: InventorySnapshot, linked: ReadonlyMap<string, Recipe> = new Map()) {
  const aliases = new Map(inventory.conversions.map((row) => [JSON.stringify([row.name, row.unit]), row]));
  const active = new Set(inventory.items.filter((item) => item.kind === "ingredient").map((item) => item.id));
  const unknownSupplies = new Set<string>();
  const amounts = new Map<string, Decimal>();
  for (const { ingredient, measurement } of recipeInputs(recipe, { target }, linked).ingredients) {
    const normalized = measurement.unit.trim().toLowerCase();
    const kilograms = /^(kg|kilograms?)$/.test(normalized);
    const unit = kilograms || /^(g|grams?)$/.test(normalized) ? "g" : normalized;
    const alias = aliases.get(JSON.stringify([ingredient.name.trim().toLowerCase(), unit]));
    if (!measurement.upper || !alias || !active.has(alias.item_id)) {
      unknownSupplies.add([ingredient.name + " (" + measurement.unit + ")", measurement.amount ? "" : measurement.warning].filter(Boolean).join(" · "));
      continue;
    }
    const quantity = measurement.upper.mul(kilograms ? 1000 : 1).mul(alias.base_per_unit);
    const before = amounts.get(alias.item_id) ?? new Decimal(0);
    amounts.set(alias.item_id, before.add(quantity));
  }
  const supplies = [...amounts].filter(([, amount]) => amount.gt(0)).sort(([a], [b]) => a.localeCompare(b))
    .map(([item, quantity]) => ({ item, quantity: quantity.toFixed(6, Decimal.ROUND_UP) }));
  return { supplies, unknownSupplies: [...unknownSupplies].sort() };
}
