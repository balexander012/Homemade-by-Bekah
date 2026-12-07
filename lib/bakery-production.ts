import Decimal from "decimal.js";
import { z } from "zod";
import type { InventorySnapshot } from "./bakery-inventory";
import { addDays, canBake, easternDate, scale, type Recipe, type Version } from "./domain";

const revision = z.number().int().min(0);
const id = z.uuid();
const units = z.number().int().min(0).max(100000);
export const productionAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("plan"), id, requirement: id, revision, target: units.min(1), day: z.iso.date() }),
  z.object({ action: z.literal("move"), id, revision, day: z.iso.date() }),
  z.object({ action: z.enum(["start", "cancel"]), id, revision }),
  z.object({ action: z.literal("record_usage"), id, revision, usage: z.record(id, z.number().min(0).max(100_000_000)) }),
  z.object({ action: z.literal("complete"), id, revision, actual: units, waste: units }),
]);
export type ProductionAction = z.infer<typeof productionAction>;

export type ProductionBatch = {
  id: string; target: number; status: "planned" | "active" | "complete" | "canceled";
  scheduled_on: string; actual_yield: number | null; yield_waste: number | null; scheduled_locked: boolean; revision: number;
  usage_recorded_at: string | null; unknown_supplies: string[];
  allocations: { item: string; name: string; unit: string; reserved: number; consumed: number }[];
};
export type ProductionRequirement = {
  id: string; order_id: string; line_id: string; version_id: string; pickup_at: string;
  units_required: number; needs_review: boolean; revision: number; batches: ProductionBatch[];
};
export function remainingProduction(requirement: ProductionRequirement) {
  const committed = requirement.batches.reduce((sum, batch) => {
    if (batch.status === "canceled") return sum;
    if (batch.status === "complete") return sum + (batch.actual_yield ?? 0) - (batch.yield_waste ?? 0);
    return sum + batch.target;
  }, 0);
  return Math.max(0, requirement.units_required - committed);
}

export function productionSchedule(requirements: ProductionRequirement[], versions: Version[]) {
  const byVersion = new Map(versions.map((recipe) => [recipe.id, recipe]));
  return requirements.map((requirement) => {
    const pickupDay = easternDate(new Date(requirement.pickup_at));
    const version = byVersion.get(requirement.version_id);
    const recipe = version?.document;
    const valid = Boolean(recipe && canBake(recipe) && ["Ready for Testing", "Tested"].includes(recipe.status) &&
      (recipe.yieldHigh === undefined || recipe.yieldHigh === recipe.yieldLow));
    const prep = recipe?.prep.map((task) => ({ title: task.title, day: addDays(pickupDay, -task.daysBefore) })) ?? [];
    return { requirement, pickupDay, prep, recipe, canPlan: valid, remaining: remainingProduction(requirement) };
  });
}

export function productionSupplies(recipe: Recipe, target: number, inventory: InventorySnapshot) {
  const aliases = new Map(inventory.conversions.map((row) => [JSON.stringify([row.name, row.unit]), row]));
  const active = new Set(inventory.items.map((item) => item.id));
  const unknownSupplies = new Set<string>();
  const amounts = new Map<string, Decimal>();
  for (const ingredient of recipe.ingredients) {
    const measurement = scale(ingredient, recipe, target);
    const normalized = measurement.unit.trim().toLowerCase();
    const kilograms = /^(kg|kilograms?)$/.test(normalized);
    const unit = kilograms || /^(g|grams?)$/.test(normalized) ? "g" : normalized;
    const alias = aliases.get(JSON.stringify([ingredient.name.trim().toLowerCase(), unit]));
    if (!measurement.upper || !alias || !active.has(alias.item_id)) {
      unknownSupplies.add(ingredient.name + " (" + measurement.unit + ")");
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
