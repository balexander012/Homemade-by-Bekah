import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { blankRecipe, type Library } from "../lib/domain";
import { calculateProductCosts, compareMoneyPeriods, convertCostQuantity, matchCostItem, moneyTotals, notebookMoneyCsv, weightedAverage, type CostInputs, type PaidCostOrder } from "../lib/notebook-costs";

const butter = { id: "butter", name: "Unsalted butter", unit: "g", quantity: "2000", revision: 0, average: ".01", latest: ".01", kind: "ingredient", aliases: ["Butter"], density: null, latestDate: null } as const;
const recipe = { ...blankRecipe(), name: "Rolls", status: "Tested" as const, yieldLow: 10,
  ingredients: [{ id: "butter", name: "Unsalted butter", quantity: 450, unit: "g", preparation: "" },
    { id: "salt", name: "Sea salt", quantity: 12, unit: "g", preparation: "" }],
  steps: [{ id: "mix", instruction: "Mix the ingredients", kind: "Work" as const, ingredients: ["butter", "salt"] }] };
const library = { versions: [{ id: "v1", recipe_id: "r1", created_at: "2026-12-08", document: recipe }],
  approvals: { r1: "v1" }, favorites: [] } as unknown as Library;
const input: CostInputs = {
  items: [{ ...butter, aliases: ["Butter"] }, { ...butter, id: "box", name: "Box", kind: "packaging",
    unit: "each", average: ".5", latest: ".8", aliases: [] }],
  products: [{ id: "rolls", name: "Rolls", price: 2200, mapping: { parts: [{ versionId: "v1", units: 4 }],
    packaging: [{ name: "Box", unit: "each", quantity: 1 }] } }],
  conversions: [], purchases: [],
};

describe("notebook purchase costs", () => {
  it.each([
    [4, "lb", "g", "1814.36948"], [1, "oz", "g", "28.349523"], [2, "kg", "g", "2000"],
    [1, "fl oz", "ml", "29.57353"], [1, "cup", "ml", "236.588"], [1, "gal", "ml", "3785.41"],
    [1, "dozen", "each", "12"], [3, "box of 6", "each", "18"], [1, "pack of 36", "each", "36"],
  ])("converts %s %s to %s", (value, from, to, expected) => expect(convertCostQuantity(value,from,to).toString()).toBe(expected));
  it("requires an explicit density and refuses unreconciled units", () => {
    expect(() => convertCostQuantity(1,"gal","g")).toThrow("density");
    expect(convertCostQuantity(1,"gal","g","1.03").toString()).toBe("3898.9723");
    expect(() => convertCostQuantity(1,"bag","g")).toThrow("verified conversion");
  });
  it("does not guess ambiguous ingredient identities", () => {
    const competing = { ...input, items: [...input.items, { ...input.items[0], id: "b2", name: "Salted butter" }] };
    expect(matchCostItem("Butters",competing).choices).toEqual(["Unsalted butter","Salted butter"]);
    expect(matchCostItem("Unsalted butter",competing).item?.id).toBe("butter");
    expect(matchCostItem("Flour",competing).item).toBeUndefined();
  });
  it("retains the on-shelf average independently of latest price and reports missing components", () => {
    const amount = convertCostQuantity(4,"lb","g");
    expect(new Decimal(21.96).div(amount).mul(convertCostQuantity(1,"lb","g")).toFixed(2)).toBe("5.49");
    expect(weightedAverage(0,null,100,1).toString()).toBe("0.01");
    expect(weightedAverage(100,"0.02",100,1).toString()).toBe("0.015");
    expect(weightedAverage(50,"0.015",50,1).toString()).toBe("0.0175");
    const [first] = calculateProductCosts(input,library);
    const [next] = calculateProductCosts({ ...input, items: input.items.map((item) => item.id === "butter" ?
      { ...item, latest: new Decimal(21.96).div(amount).toString() } : item) },library);
    expect(first.cost_now).toBe("2.3");
    expect(first.cost_next).toBe("2.6");
    expect(next.cost_next && new Decimal(next.cost_next).toFixed(2)).toBe("2.98");
    expect(first.missing_ingredients).toContain("Sea salt");
  });
});

it("uses paid-date fixtures, known card fees and immutable cost snapshots, and exports minimized customer names", () => {
  const order: PaidCostOrder = { id: "one", buyer: "Example Buyer", day: "2026-12-08", total: 2200, collected: 2200, refund: 200,
    feeCents: 70, paymentMethod: null, paymentVerified: true, providerLines: [{ id: "l1", grossCents: 2200 }], manualLines: null,
    lines: [{ id: "l1", label: "Rolls", quantity: 1 }], materials: { ingredientsCents: 300, knownIngredientCents: 300,
      packagingCents: 50, knownPackagingCents: 50, materialsCents: 350, issues: [],
      lines: [{ id: "l1", label: "Rolls", ingredientsCents: 300, units: 1 }] } };
  const result = moneyTotals([order], "2026-12-02", "2026-12-08", []);
  expect(result).toMatchObject({ sales: 20, fees: .7, cogs: 3.5, profit: 15.8, kept: .79, materialsIncomplete: false });
  expect(result.days).toHaveLength(7);
  expect(moneyTotals([order],"2026-11-09","2026-12-08",[]).days).toHaveLength(30);
  expect(moneyTotals([order],"2026-12-01","2026-12-08",[]).days).toHaveLength(8);
  expect(moneyTotals([order],"2026-12-02","2026-12-08",calculateProductCosts(input,library)).profit).toBe(result.profit);
  expect(notebookMoneyCsv(result)).toContain('"Example B."');
  expect(notebookMoneyCsv(result)).not.toContain("Example Buyer");
});

it("compares net sales with the immediately preceding equal-length period", () => {
  const paid = (day: string, total: number, refund = 0): PaidCostOrder => ({
    id: day, day, buyer: "Test buyer", total, collected: total, refund, paymentVerified: true,
    paymentMethod: null, feeCents: 0, providerLines: null, manualLines: null, lines: [], materials: null,
  });
  const orders = [
    paid("2026-11-24", 9900), paid("2026-11-25", 8000), paid("2026-12-01", 2000),
    paid("2026-12-02", 8200, 200), paid("2026-12-08", 4500), paid("2026-12-09", 9900),
  ];
  const week = compareMoneyPeriods(orders, "2026-12-02", "2026-12-08", []);
  expect(week.summary.sales).toBe(125);
  expect(week.change).toBe(.25);
  expect(compareMoneyPeriods(orders, "2026-11-25", "2026-12-01", []).change).toBeCloseTo(1 / 99);
  expect(compareMoneyPeriods([], "2026-12-02", "2026-12-08", []).change).toBeNull();
  expect(compareMoneyPeriods([orders[3]], "2026-12-02", "2026-12-08", []).change).toBeNull();
});
