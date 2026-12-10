import { expect, it } from "vitest";
import { allocatePaymentFee, materialCostsCsv, salesByProduct, type MaterialCosts } from "../lib/bakery-finance";

it("distributes each Square payment fee once with deterministic integer rounding", () => {
  const lines = [
    { id: "a", baseCents: 200 }, { id: "b", baseCents: 200 }, { id: "c", baseCents: 200 },
  ];
  expect(allocatePaymentFee(55, lines)).toEqual({ a: 19, b: 18, c: 18 });
  expect(allocatePaymentFee(-4, lines)).toEqual({ a: -2, b: -1, c: -1 });
  const sale = salesByProduct([{ payment: "one", fees: 43, lines: [
    { id: "left", name: "Bread", quantity: 1, grossCents: 600, variationId: "bread" },
    { id: "right", name: "Rolls", quantity: 2, grossCents: 600, variationId: "rolls" },
  ] }]);
  expect(sale.map((item) => item.fees)).toEqual([22, 21]);
});

it("exports material costs with Eastern dates, fractional unit costs and explicit missing values", () => {
  const period: MaterialCosts = {
    batchesTruncated: false, ordersTruncated: false,
    batches: [{ id: "batch-1", at: "2026-12-08T02:00:00Z", name: "=Cookie batch", status: "complete",
      cost: { ingredientCents: 30, knownIngredientCents: 30, perUsableUnitCents: 4.9167, unpricedMovements: 0,
        untrackedSupplies: 0, usableUnits: 6 } }],
    orders: [{ id: "order-1", pickupAt: "2026-12-12T15:00:00Z", buyer: "Fixture", cost: {
      ingredientsCents: null, knownIngredientCents: null, packagingCents: 250, knownPackagingCents: 250,
      materialsCents: null, issues: ["Match finished yield to quantities required"], lines: [],
    } }],
  };
  const exported = materialCostsCsv(period);
  expect(exported).toContain('"Batch","2026-12-07","batch-1","\'=Cookie batch",6,30,"","",4.9167,"complete"');
  expect(exported).toContain('"Order","2026-12-12","order-1","","","",250,"","","Match finished yield to quantities required"');
});
