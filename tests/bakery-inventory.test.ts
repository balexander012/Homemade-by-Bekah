import Decimal from "decimal.js";
import { expect, it } from "vitest";
import { forecastInventory, type InventorySnapshot } from "../lib/bakery-inventory";

it("uses physical stock once and rounds up known package quantities by the first required date", () => {
  const data: InventorySnapshot = { legacy: [], items: [{
    id: "butter", name: "Butter", kind: "ingredient", base_unit: "g", quantity: 500, reserved: 500, revision: 1,
    minimum_quantity: 0, pack_base_quantity: 453.59237, pack_label: "1 lb", preferred_brand: null,
    preferred_store: "Market", last_counted_at: null, last_movement_at: null, legacy_key: null,
    last_purchase: { quantity: 453.59237, costCents: 375, at: "2026-12-07T18:00:00Z" },
  }], conversions: [{ item_id: "butter", name: "butter", unit: "kg", base_per_unit: 1000 }] };
  const forecast = forecastInventory([
    { day: "2026-12-09", name: "Butter", unit: "kg", quantity: new Decimal("0.8"), source: "Early rolls" },
    { day: "2026-12-10", name: "Butter", unit: "kg", quantity: new Decimal("0.9"), source: "Weekend rolls" },
  ], data);
  expect(forecast.days.map((row) => row.missing?.toString())).toEqual(["300", "900"]);
  expect(forecast.shopping[0].amount.toString()).toBe("1200");
  expect(forecast.shopping[0].packages?.toString()).toBe("3");
  expect(forecast.shopping[0].estimatedCents?.toString()).toBe("1125");
  expect(forecast.shopping[0].day).toBe("2026-12-09");
});
