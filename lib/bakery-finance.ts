import Decimal from "decimal.js";
import { z } from "zod";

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

export type FinanceSummary = {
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
