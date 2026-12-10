import Decimal from "decimal.js";
import { z } from "zod";
import { addDays, easternDate } from "./domain";

export const financePeriod = z.object({ from: z.iso.date(), through: z.iso.date() }).refine(({ from, through }) => {
  const distance = Date.parse(through) - Date.parse(from);
  return distance >= 0 && distance <= 366 * 86400000;
});
export const manualMoneyCategories = [
  ["cash_sale", "Cash sale"], ["other_sale", "Other sale"], ["business_expense", "Operating expense"],
  ["ingredient_purchase", "Ingredient purchase"], ["packaging_purchase", "Packaging purchase"],
] as const;
const categories = manualMoneyCategories.map(([value]) => value);
const minorMoney = z.number().int().min(0).max(100_000_000);
export const manualMoney = z.object({
  id: z.uuid(), day: z.iso.date(), category: z.enum(categories), cents: minorMoney.positive(),
  taxCents: minorMoney.optional(), memo: z.string().trim().min(1).max(200),
  sourceReference: z.string().trim().min(1).max(100).optional(),
}).refine((data) => data.taxCents === undefined || data.taxCents <= data.cents);

export const costAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve_costing"), approved: z.literal(true) }),
  z.object({
    action: z.literal("opening_value"), id: z.uuid(), item: z.uuid(), revision: z.number().int().min(0),
    cents: minorMoney, note: z.string().trim().min(3).max(240),
  }),
]);
export type InventoryCosts = {
  method: "moving_weighted_average" | null; ingredientUse: number | null; packagingUse: number | null; waste: number | null;
  unknownMovements: number; openingValuesNeeded: { id: string; name: string; quantity: number; unit: string; revision: number }[];
};
export type BatchMaterialCost = {
  ingredientCents: number | null; knownIngredientCents: number | null; perUsableUnitCents: number | null;
  unpricedMovements: number; untrackedSupplies: number; usableUnits: number | null;
};
export type OrderMaterialCost = {
  ingredientsCents: number | null; knownIngredientCents: number | null; packagingCents: number | null;
  knownPackagingCents: number | null; materialsCents: number | null; issues: string[];
  lines: { id: string; label: string; units: number; ingredientsCents: number | null }[];
};
export type MaterialCosts = {
  batchesTruncated: boolean; ordersTruncated: boolean;
  batches: { id: string; at: string; name: string; status: string; cost: BatchMaterialCost }[];
  orders: { id: string; pickupAt: string; buyer: string; cost: OrderMaterialCost }[];
};
export type FinanceActivity = {
  days: { day: string; charged: number; refunded: number }[];
  recent: { kind: "sale" | "refund"; id: string; at: string; cents: number }[];
};

export type FinanceSummary = {
  activity?: FinanceActivity | null;
  costs?: InventoryCosts | null;
  materials?: MaterialCosts | null;
  payouts?: { id: string; created_at: string; status: string; amount_cents: number; entries_complete: boolean;
    entry_total: number | null; unmatched_entries: number }[] | null;
  square: {
    payments: number; collected: number; tax: number | null; tips: number | null; discounts: number | null;
    fees: number | null; taxMissing: number; feeMissing: number; refundTotalOnPaymentCohort: number;
  };
  refunds: { count: number; refunded: number; feeAdjustments: number | null };
  unmatchedRefunds: number; undatedPayments: number; missingPaymentRecords: number;
  manual: Partial<Record<(typeof categories)[number], number>>;
  inventoryPurchases: { total: number | null; unpriced: number };
  productSales: { payment: string; fees: number | null; lines: {
    id: string; name?: string; quantity?: number; grossCents?: number | null; variationId: string | null;
  }[] }[];
  productSalesTruncated: boolean;
  entries: { id: string; category: string; occurred_on: string; cents: number; tax_cents: number | null; memo: string }[];
};

export function allocatePaymentFee(total: number, lines: readonly { id: string; baseCents: number }[]) {
  const base = lines.reduce((sum, line) => sum + line.baseCents, 0);
  if (base <= 0 || !lines.length) return null;
  const allocations = lines.map((line) => {
    const exact = new Decimal(Math.abs(total)).mul(line.baseCents).div(base);
    const cents = exact.floor().toNumber();
    return { id: line.id, cents, remainder: exact.sub(cents) };
  }).sort((a, b) => b.remainder.comparedTo(a.remainder) || a.id.localeCompare(b.id, "en"));
  const missing = Math.abs(total) - allocations.reduce((sum, item) => sum + item.cents, 0);
  return Object.fromEntries(allocations.map((line, index) =>
    [line.id, (line.cents + Number(index < missing)) * Math.sign(total)]));
}

export function salesByProduct(sales: FinanceSummary["productSales"]) {
  const products = new Map<string, { name: string; units: number; gross: number; fees: number; incomplete: boolean }>();
  for (const sale of sales) {
    const rows = sale.lines.filter((line) => line.name && Number.isInteger(line.grossCents) && Number.isInteger(line.quantity));
    const fees = sale.fees !== null && rows.length === sale.lines.length ? allocatePaymentFee(
      sale.fees, rows.map(({ id, grossCents }) => ({ id, baseCents: grossCents! })),
    ) : null;
    for (const line of rows) {
      const key = line.variationId ?? line.name!;
      const before = products.get(key) ?? { name: line.name!, units: 0, gross: 0, fees: 0, incomplete: false };
      before.units += line.quantity!;
      before.gross += line.grossCents!;
      before.fees += fees?.[line.id] ?? 0;
      before.incomplete ||= !fees;
      products.set(key, before);
    }
  }
  return [...products].map(([id, product]) => ({ id, ...product })).sort((a, b) => a.name.localeCompare(b.name));
}

const categoryByVariation: Record<string, string> = {
  CZDY75PL664V52LT5Z7QJGSM: "Cinnamon rolls",
  WFOEG47RZMFZ7O6ZQ5TYVMU2: "Sourdough",
  UNTJOHL27BNLOZHJHQDXTWWP: "Sourdough",
  YUUFSKLWYN27AOFCQLDFJHHO: "Sourdough",
  BCQYOOYDXZBXZAUQGQHSMJED: "Sourdough",
  C7QRH4O5WBALIF6VVCCXRAM3: "Mini cookie jars",
  E7LLQIG47M4LY5AOT3V6NYML: "Cookie boxes",
  I4EEWTQDEQPC3X3XFOVUWJOO: "Cookie boxes",
};

export function salesByCategory(products: ReturnType<typeof salesByProduct>) {
  const groups = new Map<string, number>();
  for (const product of products) {
    const category = categoryByVariation[product.id] ?? "Uncategorized";
    groups.set(category, (groups.get(category) ?? 0) + product.gross);
  }
  return [...groups].sort((a, b) => b[1] - a[1]);
}

export function financeTimeline(days: FinanceActivity["days"], from: string, through: string) {
  const count = Math.round((Date.parse(through) - Date.parse(from)) / 86400000) + 1;
  const step = Math.ceil(count / 12);
  const byDay = new Map(days.map((row) => [row.day, row]));
  return Array.from({ length: Math.ceil(count / step) }, (_, index) => {
    const offset = index * step;
    const size = Math.min(step, count - offset);
    const totals = { from: addDays(from, offset), through: addDays(from, offset + size - 1), charged: 0, refunded: 0 };
    for (let day = 0; day < size; day++) {
      const row = byDay.get(addDays(from, offset + day));
      totals.charged += row?.charged ?? 0;
      totals.refunded += row?.refunded ?? 0;
    }
    return totals;
  });
}

export function financeCsv(summary: FinanceSummary) {
  const rows: [string, string, string | number | null][] = [
    ["Square", "Total charged", summary.square.collected],
    ["Square", "Verified tax collected", summary.square.tax],
    ["Square", "Tips", summary.square.tips],
    ["Square", "Verified fees", summary.square.fees],
    ["Square", "Matched refunds in period", summary.refunds.refunded],
    ["Square", "Refund fee adjustments", summary.refunds.feeAdjustments],
    ["Inventory", "Purchases with recorded costs", summary.inventoryPurchases.total],
  ];
  if (summary.costs) rows.push(
    ["Production", "Cost of ingredients used", summary.costs.ingredientUse],
    ["Production", "Cost of packaging used", summary.costs.packagingUse],
    ["Production", "Cost of recorded waste and expiration", summary.costs.waste],
  );
  for (const entry of summary.entries) rows.push([entry.occurred_on, entry.memo, entry.cents]);
  return csv([["Source or date", "Description", "Amount in cents"], ...rows]);
}

export function materialCostsCsv(materials: MaterialCosts) {
  return csv([
    ["Record", "Date (Eastern)", "Reference", "Name", "Usable units", "Ingredients in cents", "Packaging in cents",
      "Order materials in cents", "Ingredient cost per usable unit in cents", "Coverage"],
    ...materials.batches.map(({ at, id, name, status, cost }) => [
      "Batch", easternDate(new Date(at)), id, name, cost.usableUnits, cost.ingredientCents, null,
      null, cost.perUsableUnitCents, cost.ingredientCents === null ? "Ingredient cost incomplete" : status,
    ]),
    ...materials.orders.map(({ pickupAt, id, cost }) => [
      "Order", easternDate(new Date(pickupAt)), id, null, null, cost.ingredientsCents, cost.packagingCents,
      cost.materialsCents, null, cost.issues.join(" · "),
    ]),
  ]);
}

function csv(rows: (string | number | null)[][]) {
  return rows.map((row) => row.map((value) => {
    if (typeof value === "number") return String(value);
    let field = value ?? "";
    if (["=", "+", "@", "-", "\t", "\r"].includes(field[0])) field = "'" + field;
    return '"' + field.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n") + "\r\n";
}
