import Decimal from "decimal.js";
import { z } from "zod";
import type { Dashboard } from "./bakery-orders";

const label = z.string().trim().min(1).max(100);
const unit = z.string().trim().toLowerCase().min(1).max(30);
const quantity = z.number().finite().min(0).max(100_000_000);
export const inventoryAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), id: z.uuid(), kind: z.enum(["ingredient", "packaging"]),
    name: label, unit, brand: label.optional(), store: label.optional(), supplier: label.optional(),
    packQuantity: quantity.positive().optional(), packLabel: label.optional(), minimum: quantity.optional(),
    barcode: z.string().regex(/^[0-9]{8,18}$/).optional(), legacyKey: z.string().max(220).optional() }),
  z.object({ action: z.literal("conversion"), item: z.uuid(), name: label, unit, factor: z.number().positive().max(1000000) }),
  z.object({ action: z.literal("movement"), id: z.uuid(), item: z.uuid(), revision: z.number().int().min(0),
    kind: z.enum(["count", "receive", "waste", "expired", "return", "correction"]),
    quantity: z.number().min(-100_000_000).max(100_000_000), costCents: z.number().int().min(0).max(100_000_000).optional(),
    supplier: label.optional(), lot: label.optional(), expiresOn: z.iso.date().optional(), note: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("shopping_add"), id: z.uuid(), item: z.uuid().optional(), neededOn: z.iso.date(),
    label, store: label.optional(), quantity: quantity.positive().optional(), packs: z.number().int().min(1).max(100000).optional(),
    estimateCents: z.number().int().min(0).max(100_000_000).optional(), suggested: z.boolean().optional(),
    note: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("shopping_step"), id: z.uuid(), revision: z.number().int().min(0),
    state: z.enum(["purchased","received","canceled"]), expectedOn: z.iso.date().optional(),
    bought: quantity.positive().optional(), received: quantity.positive().optional(),
    costCents: z.number().int().min(0).max(100_000_000).optional(), note: z.string().trim().max(500).optional(),
    receipt: label.optional() }),
]);
export type InventoryItem = {
  id: string; name: string; kind: "ingredient" | "packaging"; base_unit: string; quantity: number | null; revision: number;
  minimum_quantity: number; reserved: number; preferred_brand: string | null; preferred_store: string | null;
  pack_base_quantity: number | null; pack_label: string | null; last_counted_at: string | null; last_movement_at: string | null;
  legacy_key: string | null;
  last_purchase: { quantity: number; costCents: number | null; at: string } | null;
};
export type ShoppingItem = {
  id: string; item_id: string | null; label: string; needed_on: string; store: string | null;
  quantity: number | null; pack_count: number | null; estimate_cents: number | null;
  state: "planned" | "purchased" | "received"; received_quantity: number | null; cost_cents: number | null;
  expected_on: string | null; note: string | null; revision: number;
};
export type InventorySnapshot = {
  shopping?: ShoppingItem[] | null;
  demand?: Dashboard;
  items: InventoryItem[];
  conversions: { item_id: string; name: string; unit: string; base_per_unit: number }[];
  legacy: { key: string; quantity: number; revision: number }[];
};
export type DatedDemand = { day: string; name: string; unit: string; quantity: Decimal; source: string; kind?: InventoryItem["kind"] };
type DatedSupply = { itemId: string; day: string; quantity: Decimal };
type DatedCommitment = { itemId: string; day: string; quantity: Decimal };

export function forecastInventory(
  demand: readonly DatedDemand[], stock: InventorySnapshot,
  { incoming = [], otherCommitments = [] }: { incoming?: DatedSupply[]; otherCommitments?: DatedCommitment[] } = {},
) {
  const items = new Map(stock.items.map((item) => [item.id, item]));
  const aliases = new Map(stock.conversions.map((entry) => [JSON.stringify([entry.name, entry.unit]), entry]));
  const shortages: { name: string; unit: string; source: string; day: string }[] = [];
  const lines = new Map<string, { item: InventoryItem; day: string; quantity: Decimal; sources: Set<string> }>();
  for (const row of demand) {
    const alias = aliases.get(JSON.stringify([row.name.trim().toLowerCase(), row.unit.trim().toLowerCase()]));
    const item = alias && items.get(alias.item_id);
    if (!alias || !item || row.kind && item.kind !== row.kind) {
      shortages.push(row);
      continue;
    }
    const key = JSON.stringify([row.day, item.id]);
    const group = lines.get(key) ?? { day: row.day, item, quantity: new Decimal(0), sources: new Set<string>() };
    group.quantity = group.quantity.add(row.quantity.mul(alias.base_per_unit));
    group.sources.add(row.source);
    lines.set(key, group);
  }
  const remaining = new Map<string, { balance: Decimal; through: string }>();
  // Only commitments outside this demand set are subtracted here. The demand
  // itself consumes available stock in date order.
  const days = [...lines.values()].sort((a, b) => a.day.localeCompare(b.day)).map(({ item, day, quantity, sources }) => {
    const previous = remaining.get(item.id);
    const extra = incoming.filter((row) => row.itemId === item.id && row.day <= day && (!previous || row.day > previous.through));
    const commitments = otherCommitments.filter((row) => row.itemId === item.id && row.day <= day && (!previous || row.day > previous.through));
    const baseline = previous?.balance ?? new Decimal(item.quantity ?? 0).sub(item.minimum_quantity);
    const supply = extra.reduce((balance, row) => balance.add(row.quantity), baseline);
    const afterCommitments = commitments.reduce((balance, row) => balance.sub(row.quantity), supply);
    const afterDemand = afterCommitments.sub(quantity);
    remaining.set(item.id, { balance: Decimal.max(0, afterDemand), through: day });
    return { item, day, quantity, sources: [...sources], missing: item.quantity === null ? null : Decimal.max(0, afterDemand.neg()) };
  });
  const aggregate = new Map<string, { item: InventoryItem; day: string; amount: Decimal }>();
  for (const row of days) {
    if (!row.missing?.gt(0)) continue;
    const shopping = aggregate.get(row.item.id) ?? { item: row.item, day: row.day, amount: new Decimal(0) };
    shopping.amount = shopping.amount.add(row.missing);
    aggregate.set(row.item.id, shopping);
  }
  const shopping = [...aggregate.values()].map(({ item, day, amount }) => {
    const packages = item.pack_base_quantity ? amount.div(item.pack_base_quantity).ceil() : null;
    const price = item.last_purchase;
    const estimatedCents = packages && item.pack_base_quantity && price?.costCents != null && price.quantity > 0
      ? packages.mul(item.pack_base_quantity).mul(price.costCents).div(price.quantity).toDecimalPlaces(0) : null;
    return { item, day, amount, packages, estimatedCents };
  });
  return { days, shopping, missingConversions: shortages };
}
