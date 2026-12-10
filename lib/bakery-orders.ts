import Decimal from "decimal.js";
import { z } from "zod";
import type { DatedDemand } from "./bakery-inventory";
import { addDays, canBake, easternDate, recipeInputs, zone, type Library, type Recipe } from "./domain";

const label = z.string().trim().min(1).max(100);
export const variantId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/);
export const pickupLineId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const timestamp = z.iso.datetime({ offset: true });
const count = z.number().int().min(0).max(10000);
const versionPart = z.object({ versionId: z.uuid(), units: count.min(1), flavor: label.optional() });
const supply = z.object({ name: label, quantity: count.min(1), unit: label });
export const mapping = z.object({ parts: z.array(versionPart).max(20), packaging: z.array(supply).max(10) });
export type PackagingSupply = z.infer<typeof supply>;
const windowIdentity = { windowId: z.uuid(), revision: count };
const times = { label, opensAt: timestamp, closesAt: timestamp };
const checkoutCatalogFields = {
  id: variantId, label, variationId: pickupLineId, size: z.number().int().min(0).max(100),
  flavors: z.record(variantId, label), active: z.boolean(), revision: z.number().int().min(-1),
};
export const dashboardAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync_sandbox_pickups") }),
  z.object({ action: z.literal("schedule_window_email"), windowId: z.uuid(), kind: z.enum(["orders_open","orders_closing"]), at: timestamp }),
  z.object({ action: z.literal("schedule_window_sms"), windowId: z.uuid(), kind: z.enum(["open","closing"]), at: timestamp }),
  z.object({ action: z.literal("checkout_catalog"), ...checkoutCatalogFields }),
  z.object({ action: z.literal("catalog_production_profile"), id: variantId,
    revision: z.number().int().min(-1), catalogRevision: z.number().int().min(0), mapping }),
  z.object({ action: z.literal("retry_square_record"), kind: z.enum(["payment", "order"]), reference: pickupLineId }),
  z.object({ action: z.literal("sync_square_pickups"), automatic: z.boolean().optional() }),
  z.object({ action: z.literal("create_window"), ...times }),
  z.object({ action: z.literal("edit_window"), ...windowIdentity, ...times }),
  z.object({ action: z.enum(["open", "close", "notify"]), ...windowIdentity }),
  z.object({ action: z.literal("availability"), ...windowIdentity, variantId, soldOut: z.boolean() }),
  z.object({ action: z.literal("variant"), ...windowIdentity, variantId, label, price: z.number().int().min(1).max(1000000), capacity: count, mapping: mapping.nullable() }),
  z.object({ action: z.literal("slot"), ...windowIdentity, pickupAt: timestamp, capacity: count.max(1000) }),
  z.object({ action: z.literal("pickup"), orderId: z.uuid() }),
  z.object({ action: z.literal("map_pickup_line"), orderId: z.uuid(),
    lineId: pickupLineId, reusable: z.boolean().optional(), mapping: mapping.refine((value) => value.parts.length > 0) }),
  z.object({ action: z.literal("set_packaging"), orderId: z.uuid(), lineId: pickupLineId,
    expected: z.array(supply).max(10), supplies: z.array(supply).min(1).max(10) }),
  z.object({ action: z.literal("record_packing"), orderId: z.uuid(), token: z.string().regex(/^[0-9a-f]{32}$/),
    usage: z.record(z.uuid(), z.number().min(0).max(100_000_000)).refine((value) => Object.keys(value).length <= 500) }),
  z.object({ action: z.literal("resolve_refund"), orderId: z.uuid(), refund: z.number().int().positive(), cancelled: z.record(pickupLineId, count) }),
  z.object({ action: z.literal("stock"), key: z.string().min(1).max(220), quantity: z.number().min(0).max(100000000), revision: z.number().int().min(-1) }),
]);
export type DashboardAction = z.infer<typeof dashboardAction>;
export const orderLine = z.object({ id: variantId, label, quantity: count.min(1), mapping: mapping.nullable() });
export type CookieAllocation = Record<string, number>;
type SavedMapping = z.infer<typeof mapping> & { productionApproved?: boolean };
export type PickupLine = Omit<z.infer<typeof orderLine>, "mapping"> & {
  mapping: SavedMapping | null; variantId?: string; cookieAllocation?: CookieAllocation | null; miniJarFlavor?: string | null;
};
const buyer = { buyer: z.string().trim().min(1).max(120), email: z.email().max(254), pickup: timestamp };
const nonemptyItems = z.record(variantId, count.min(1).max(1000))
  .refine((items) => { const size = Object.keys(items).length; return size > 0 && size <= 50; });
export const checkoutSelection = z.object({
  variantId, catalogRevision: z.number().int().min(0), quantity: count.min(1).max(1000),
  flavors: z.record(variantId, count.min(1).max(100)),
});
export const checkoutAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("catalog") }),
  z.object({ action: z.literal("reserve"), id: z.uuid(), windowId: z.uuid(), ...buyer, items: nonemptyItems,
    selections: z.array(checkoutSelection).min(1).max(50).optional() }),
  z.object({ action: z.enum(["begin", "cancel_fulfillment", "bound_status"]), id: z.uuid() }),
  z.object({ action: z.literal("begin_square"), id: z.uuid(), squareOrderId: pickupLineId }),
  z.object({ action: z.literal("register"), id: z.uuid(), ...buyer, amount: z.number().int().min(1).max(100000000), test: z.boolean(),
    items: z.array(orderLine).min(1).max(50).refine((items) => new Set(items.map((item) => item.id)).size === items.length) }),
  z.object({ action: z.literal("reconcile"), id: z.uuid(), paymentId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/) }),
]);
export type Order = {
  kitchen_state?: "new" | "confirmed" | "preparing" | "ready";
  id: string; buyer: string; window_id?: string | null; pickup_at: string; picked_up_at: string | null;
  status: "held" | "paid" | "cancelled" | "refunded" | "paying"; manual_confirmed_at?: string | null; cancelled_at?: string | null; test: boolean; total: number; refund: number;
  refund_reviewed: number; items: PickupLine[]; cancelled_lines: Record<string, number>;
  production?: OrderProduction[];
  packing?: {
    state: "ready" | "missing"; token: string;
    supplies: { id: string; name: string; unit: string; expected: number }[]; issues: string[];
  } | { state: "packed" | "review"; packedAt: string; costCents: number | null;
    supplies: { id: string; name: string; unit: string; expected: number; used: number }[] } | null;
};
export type Variant = {
  id: string; label: string; price: number; capacity: number; sold_out: boolean; mapping: z.infer<typeof mapping> | null;
};
export type CheckoutCatalogItem = {
  id: string; label: string; square_variation_id: string; selection_size: number;
  flavors: Record<string, string>; active: boolean; revision: number;
};
export type CatalogProductionProfile = {
  catalog_id: string; catalog_revision: number; revision: number; mapping: z.infer<typeof mapping>;
};
export type OrderingWindow = {
  id: string; label: string; state: "draft" | "open" | "closed"; opens_at: string; closes_at: string; revision: number;
  email: "none" | "pending" | "sending" | "sent" | "failed" | "review" | "skipped";
  variants: Variant[]; slots: { pickup_at: string; capacity: number }[];
};
export type SandboxPickup = Pick<Order, "id" | "pickup_at" | "items" | "status" | "cancelled_at" | "picked_up_at">;
export type ProductionBatchProgress = {
  id: string; status: "planned" | "active" | "complete" | "canceled"; target: number; scheduled_on: string;
  actual_yield: number | null; yield_waste: number | null; usage_recorded_at: string | null;
};
type OrderProduction = {
  line_id: string; version_id: string; units_required: number; needs_review: boolean; batches: ProductionBatchProgress[];
};
type BatchCommitment = { batchId: string; itemId: string; day: string; quantity: number };
export type Dashboard = { orders: Order[]; windows: OrderingWindow[]; stock: { key: string; quantity: number; revision: number }[];
  batchCommitments?: BatchCommitment[] };
export function openOrderCount(orders: Dashboard["orders"]) {
  return orders.filter((order) => !order.test && !order.picked_up_at && !order.cancelled_at &&
    (order.status === "paid" || (order.status === "refunded" && order.refund < order.total) ||
      (order.status === "held" && order.manual_confirmed_at))).length;
}
export type ScheduledWindowEmail = { window: string; kind: "orders_open" | "orders_closing"; sendAt: string; state: string };
export type SquareSyncStatus = {
  checkedThrough: string | null;
  lastWebhookAt: string | null;
  pending: number;
  issues: { kind: "payment" | "order"; reference: string; reason: string; updatedAt: string; needsReview: boolean }[];
};
export type PublicAvailability = { open: boolean; id?: string; label?: string; revision?: number; opensAt?: string; closesAt?: string;
  slots: string[]; variants: { id: string; label: string; price: number; available: boolean }[] };
export const closedAvailability: PublicAvailability = { open: false, variants: [], slots: [] };

export function pickupLabel(when: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(when));
}

export function easternInput(when?: string) {
  if (!when) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" })
    .formatToParts(new Date(when));
  return parts.map((part) => part.value).join("").replace(" ", "T");
}

export function easternInstant(input: string) {
  const utc = Date.parse(input + "Z");
  if (!Number.isFinite(utc)) throw new Error("Enter a date and time.");
  const matches = [4, 5].map((offset) => new Date(utc + offset * 3600000).toISOString())
    .filter((iso) => easternInput(iso) === input);
  if (matches.length !== 1) throw new Error("Choose an Eastern time outside the daylight-saving clock change.");
  return matches[0];
}

export function remaining(order: Pick<Order, "cancelled_lines">, line: Order["items"][number]) {
  return Math.max(0, line.quantity - (order.cancelled_lines[line.id] ?? 0));
}

export function stockKey(name: string, unit: string) {
  return JSON.stringify([name.trim().toLowerCase(), unit.trim().toLowerCase()]);
}

export function completeCookieMapping(line: PickupLine) {
  if (!line.cookieAllocation && line.miniJarFlavor == null) return true;
  const parts = line.mapping?.parts ?? [];
  const packagePerItem = line.mapping?.packaging[0];
  if (packagePerItem?.quantity !== 1 || packagePerItem.unit !== "each") return false;
  if (line.miniJarFlavor != null) {
    return Boolean(line.miniJarFlavor && parts.length === 1 && parts[0].flavor === line.miniJarFlavor &&
      Number.isInteger(parts[0].units) && parts[0].units >= 1 && parts[0].units <= 10000);
  }
  const expected = Object.entries(line.cookieAllocation ?? {});
  return expected.length > 0 && parts.length === expected.length &&
    expected.every(([flavor, units]) => parts.some((part) => part.flavor === flavor && part.units === units));
}

export function testedProductionRecipe(recipe: Recipe) {
  return recipe.status === "Tested" && canBake(recipe) &&
    (Boolean(recipe.doughYield) || recipe.yieldHigh === undefined || recipe.yieldHigh === recipe.yieldLow);
}

export function productionProgress(units: number, batches: readonly ProductionBatchProgress[]) {
  let planned = 0;
  let active = 0;
  let complete = 0;
  for (const batch of batches) {
    if (batch.status === "planned") planned += batch.target;
    if (batch.status === "active") active += batch.target;
    if (batch.status === "complete") complete += (batch.actual_yield ?? 0) - (batch.yield_waste ?? 0);
  }
  return { planned, active, complete, unplanned: Math.max(0, units - planned - active - complete) };
}

export function productionPlan(data: Dashboard, library: Library) {
  const open = data.orders.filter((order) => !order.picked_up_at && !order.cancelled_at && !order.test);
  const orders = open.filter((order) => (order.status === "paid" || (order.status === "held" && order.manual_confirmed_at) ||
    (order.status === "refunded" && order.refund_reviewed === order.refund)) &&
    order.items.some((line) => remaining(order, line) > 0))
    .sort((a, b) => Date.parse(a.pickup_at) - Date.parse(b.pickup_at) || a.id.localeCompare(b.id));
  const groups = new Map<string, { day: string; label: string; quantity: number }>();
  const bakeGroups = new Map<string, { day: string; versionId: string; target: number; planned: number; active: number; complete: number; unplanned: number; review: boolean }>();
  const prep = new Map<string, { day: string; versionId: string; target: number }>();
  const forecastedBatches = new Set<string>();
  const supply = new Map<string, { name: string; unit: string; amount: Decimal }>();
  const datedDemand: DatedDemand[] = [];
  const missing = new Set<string>();
  const unmapped = new Map<string, { orderId: string; lineId: string; label: string; quantity: number; day: string }>();
  const versions = new Map(library.versions.map((version) => [version.id, version]));
  const linkedRecipes = new Map(library.versions.map(({ id, document }) => [id, document]));
  function need(name: string, unit: string, amount: Decimal, day: string, source: string, kind: DatedDemand["kind"] = "ingredient") {
    datedDemand.push({ day, name, unit, quantity: amount, source, kind });
    const key = stockKey(name, unit);
    const current = supply.get(key);
    supply.set(key, { name, unit, amount: (current?.amount ?? new Decimal(0)).add(amount) });
  }
  function planIngredients(day: string, versionId: string, target: number) {
    if (target <= 0) return;
    const key = JSON.stringify([day, versionId]);
    prep.set(key, { day, versionId, target: (prep.get(key)?.target ?? 0) + target });
  }
  for (const order of orders) {
    const day = easternDate(new Date(order.pickup_at));
    const packingRecorded = order.packing?.state === "packed" || order.packing?.state === "review";
    if (order.packing?.state === "review") missing.add(`Review packaging already used for the ${pickupLabel(order.pickup_at)} pickup.`);
    for (const line of order.items) {
      const quantity = remaining(order, line);
      if (!quantity) continue;
      // Square line IDs are unique to each order. Use the displayed product and
      // flavor combination to group the same item across multiple orders.
      const key = JSON.stringify([day, line.label]);
      groups.set(key, { day, label: line.label, quantity: (groups.get(key)?.quantity ?? 0) + quantity });
      const needsRecipe = () => unmapped.set(JSON.stringify([order.id, line.id]),
        { orderId: order.id, lineId: line.id, label: line.label, quantity, day });
      if (!completeCookieMapping(line)) {
        needsRecipe();
        missing.add(line.miniJarFlavor != null
          ? line.miniJarFlavor ? `${line.label} needs a flavor recipe, a confirmed cookie count and one jar per item sold.`
            : `${line.label} needs a verified jar flavor before baking.`
          : line.cookieAllocation && Object.keys(line.cookieAllocation).length
          ? `${line.label} needs a recipe for each ordered flavor and one box per item sold.`
          : `${line.label} needs verified cookie counts from Square before baking.`);
        continue;
      }
      if (!line.mapping?.parts.length) {
        needsRecipe();
        missing.add(`${line.label} needs a recipe, yield unit, and flavor allocation.`);
      }
      if (!line.mapping?.packaging.length) missing.add(`${line.label} needs a packaging mapping.`);
      if (!packingRecorded) {
        for (const row of line.mapping?.packaging ?? []) need(row.name, row.unit, new Decimal(row.quantity).mul(quantity), day, line.label, "packaging");
      }
      const unitsByVersion = new Map<string, number>();
      for (const part of line.mapping?.parts ?? []) {
        unitsByVersion.set(part.versionId, (unitsByVersion.get(part.versionId) ?? 0) + part.units * quantity);
      }
      for (const [versionId, units] of unitsByVersion) {
        const version = versions.get(versionId);
        if (!version || !testedProductionRecipe(version.document) ||
          (!line.mapping?.productionApproved && library.approvals[version.recipe_id] !== version.id)) {
          needsRecipe();
          missing.add(`${version?.document.name ?? "A mapped recipe"} needs an approved, tested recipe with an exact yield.`);
          continue;
        }
        const requirement = order.production?.find((row) => row.line_id === line.id && row.version_id === versionId);
        const recorded = requirement?.batches ?? [];
        const progress = productionProgress(units, recorded);
        const review = Boolean(requirement && (requirement.needs_review || requirement.units_required !== units));
        const groupKey = JSON.stringify([day, versionId]);
        const group = bakeGroups.get(groupKey) ?? { day, versionId, target: 0, planned: 0, active: 0, complete: 0, unplanned: 0, review: false };
        group.target += units;
        group.planned += progress.planned;
        group.active += progress.active;
        group.complete += Math.min(progress.complete, units);
        group.unplanned += progress.unplanned;
        group.review ||= review;
        bakeGroups.set(groupKey, group);
        if (review) {
          missing.add(`Review the revised ${version.document.name} batches for the ${pickupLabel(order.pickup_at)} pickup.`);
          continue;
        }
        if (order.production && !requirement) missing.add(`Refresh production for ${line.label} before planning ${version.document.name}.`);
        planIngredients(day, versionId, progress.unplanned);
        for (const batch of recorded) {
          if ((batch.status !== "planned" && batch.status !== "active") || batch.usage_recorded_at) continue;
          planIngredients(batch.scheduled_on, versionId, batch.target);
          forecastedBatches.add(batch.id);
        }
      }
    }
  }
  const bakes = [...bakeGroups.values()].map((row) => {
    const { name, yieldUnit: unit } = linkedRecipes.get(row.versionId)!;
    return { ...row, name, unit };
  });
  for (const row of prep.values()) {
    const recipe = versions.get(row.versionId)!.document;
    if (row.target > 100000) missing.add(`${recipe.name} exceeds the maximum batch target. Split production into smaller runs.`);
    for (const { ingredient, measurement, recipe: source, daysBefore } of recipeInputs(recipe, { target: row.target }, linkedRecipes).ingredients) {
      if (measurement.warning) missing.add(`${source.name} · ${ingredient.name}. ${measurement.warning}`);
      if (!measurement.upper || !measurement.unit.trim()) {
        if (!measurement.warning) missing.add(`${source.name} · ${ingredient.name} needs a measured unit.`);
        continue;
      }
      const neededOn = addDays(row.day, -daysBefore);
      const unit = measurement.unit.trim().toLowerCase();
      if (/^(g|grams?)$/.test(unit)) need(ingredient.name, "g", measurement.upper, neededOn, source.name);
      else if (/^(kg|kilograms?)$/.test(unit)) need(ingredient.name, "g", measurement.upper.mul(1000), neededOn, source.name);
      else need(ingredient.name, measurement.unit, measurement.upper, neededOn, source.name);
    }
  }
  const inventory = new Map(data.stock.map((row) => [row.key, row]));
  const shortages = [...supply].map(([key, item]) => {
    const stock = inventory.get(key);
    return { key, ...item, onHand: stock?.quantity ?? null, revision: stock?.revision ?? -1,
      shortage: stock ? Decimal.max(0, item.amount.sub(stock.quantity)) : null };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const otherCommitments = (data.batchCommitments ?? []).filter(({ batchId }) => !forecastedBatches.has(batchId))
    .map(({ itemId, day, quantity }) => ({ itemId, day, quantity: new Decimal(quantity) }));
  return { orders, groups: [...groups.values()], bakes, shortages, datedDemand, otherCommitments, missing: [...missing], unmapped: [...unmapped.values()],
    refundReview: open.filter((order) => (order.status === "paid" || order.status === "refunded") && order.refund > 0 && order.refund_reviewed !== order.refund),
    unresolved: data.orders.filter((order) => order.status === "paying") };
}
