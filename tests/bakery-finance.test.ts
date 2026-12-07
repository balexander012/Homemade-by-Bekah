import { expect, it } from "vitest";
import { allocatePaymentFee, salesByProduct } from "../lib/bakery-finance";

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
