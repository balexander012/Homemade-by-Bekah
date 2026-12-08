import Decimal from "decimal.js";
import type { Recipe, Selection } from "./domain";

export function roundCakeSource(recipe: Pick<Recipe, "category" | "yieldLow" | "yieldHigh" | "yieldUnit" | "panDiameterInches">) {
  if (recipe.category !== "Cakes" || !recipe.yieldLow || !Number.isInteger(recipe.yieldLow) ||
      (recipe.yieldHigh !== undefined && recipe.yieldHigh !== recipe.yieldLow)) return null;
  const source = /^(\d+(?:\.\d+)?)[ -]inch layers?$/i.exec(recipe.yieldUnit);
  if (!source && !/^layers?$/i.test(recipe.yieldUnit)) return null;
  const diameter = recipe.panDiameterInches ?? (source ? Number(source[1]) : null);
  return diameter && diameter > 0 ? { diameter, layers: recipe.yieldLow } : null;
}

export function roundCakeBatchFactor(source: { diameter: number; layers: number }, target: {
  diameter: number; layers: number; originalDepth?: number; depth?: number;
}) {
  if (![source.diameter, source.layers, target.diameter, target.layers].every((value) => Number.isFinite(value) && value > 0) ||
      !Number.isInteger(source.layers) || !Number.isInteger(target.layers)) return null;
  const depthProvided = target.originalDepth !== undefined || target.depth !== undefined;
  if (depthProvided && (!target.originalDepth || !target.depth || !Number.isFinite(target.originalDepth) ||
      !Number.isFinite(target.depth) || target.originalDepth <= 0 || target.depth <= 0)) return null;
  const depthFactor = depthProvided ? new Decimal(target.depth!).div(target.originalDepth!) : new Decimal(1);
  return new Decimal(target.diameter).div(source.diameter).pow(2).mul(target.layers).div(source.layers).mul(depthFactor);
}

export function batterPerPan(batterGrams: number, pans: number, capacityGrams?: number) {
  if (!Number.isFinite(batterGrams) || batterGrams <= 0 || !Number.isInteger(pans) || pans < 1 ||
      (capacityGrams !== undefined && (!Number.isFinite(capacityGrams) || capacityGrams <= 0))) return null;
  const amount = new Decimal(batterGrams).div(pans);
  return { amount, exceedsCapacity: capacityGrams === undefined ? null : amount.gt(capacityGrams) };
}

export function cakePanLabel(pans: NonNullable<Selection["cakePans"]>) {
  return pans.count + (pans.diameterInches ? ` × ${pans.diameterInches}-inch` : "") + (pans.count === 1 ? " pan" : " pans");
}
