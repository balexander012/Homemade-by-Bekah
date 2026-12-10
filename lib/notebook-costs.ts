import Decimal from "decimal.js";
import { z } from "zod";
import { addDays, recipeInputs, type Library } from "./domain";
import { testedProductionRecipe } from "./bakery-orders";
import type { OrderMaterialCost } from "./bakery-finance";

export const purchaseInput = z.object({
  item: z.string().trim().min(1).max(100), quantity: z.number().positive().max(100_000_000),
  unit: z.string().trim().min(1).max(40), total_paid: z.number().nonnegative().max(1_000_000),
  store: z.string().trim().max(100).optional(), purchased_on: z.iso.date().optional(), confirm: z.boolean().default(false),
  preview_token: z.string().max(5000).optional(),
});

type MoneyDecimal = string | number;
export type CostItem = { id: string; name: string; kind: "ingredient" | "packaging"; unit: string; revision: number;
  aliases: string[]; density: string | null; quantity: string | null; average: string | null; latest: string | null; latestDate: string | null };
export type Purchase = { id: string; item_id: string; purchased_on: string; pack_quantity: number; pack_unit: string;
  total_cents: number | null; base_quantity: number; store: string | null; at: string };
type Part = { versionId: string; units: number };
type Packaging = { name: string; unit: string; quantity: number };
type Mapping = { parts: Part[]; packaging: Packaging[]; flavors?: Record<string, Part | Part[]> };
export type CostInputs = { items: CostItem[]; products: { id: string; name: string; price: number | null; mapping: Mapping | null }[];
  conversions: { item: string; name: string; unit: string; factor: MoneyDecimal }[]; purchases: Purchase[] };
export type ProductCost = { id: string; name: string; price: number | null; cost_now: string | null; cost_next: string | null;
  margin: string | null; missing_ingredients: string[]; color: number };
export type CostReport = { products: ProductCost[]; ingredients: CostItem[]; purchases: Purchase[] };
export type PurchaseResult = { status: "question"; message: string; choices?: string[] } |
  { status: "preview" | "saved"; message: string; preview_token?: string };

const units: Record<string, [string, string]> = {
  g: ["g","1"], gram: ["g","1"], grams: ["g","1"], kg: ["g","1000"], kilogram: ["g","1000"], kilograms: ["g","1000"],
  lb: ["g","453.59237"], lbs: ["g","453.59237"], pound: ["g","453.59237"], pounds: ["g","453.59237"],
  oz: ["g","28.349523"], ounce: ["g","28.349523"], ounces: ["g","28.349523"],
  ml: ["ml","1"], millilitre: ["ml","1"], millilitres: ["ml","1"], milliliter: ["ml","1"], milliliters: ["ml","1"],
  l: ["ml","1000"], liter: ["ml","1000"], litre: ["ml","1000"],
  "fl oz": ["ml","29.573530"], "fluid ounce": ["ml","29.573530"], "fluid ounces": ["ml","29.573530"],
  cup: ["ml","236.588"], cups: ["ml","236.588"], gal: ["ml","3785.41"], gallon: ["ml","3785.41"], gallons: ["ml","3785.41"],
  dozen: ["each","12"], dozens: ["each","12"], each: ["each","1"], item: ["each","1"], items: ["each","1"],
  count: ["each","1"], piece: ["each","1"], pieces: ["each","1"],
};
const normalizeUnit = (unit: string) => unit.toLowerCase().trim().replace(/\./g, "").replace(/\s+/g, " ");
export const itemKey = (name: string) => name.toLowerCase().trim().normalize("NFKC").replace(/\b([a-z]+(?:ch|sh|ss|x|z))es\b/g, "$1").replace(/\b([a-z]{2,})ies\b/g, "$1y").replace(/\b([a-z]{3,}[^s])s\b/g, "$1").replace(/\s+/g, " ");
const itemNames = (item: CostItem, input: CostInputs) => [item.name, ...item.aliases,
  ...input.conversions.filter((entry) => entry.item === item.id).map((entry) => entry.name)];

export function matchCostItem(name: string, input: CostInputs, kind?: CostItem["kind"]) {
  const normalized = itemKey(name);
  const candidates = input.items.filter((item) => !kind || item.kind === kind);
  const exact = candidates.filter((item) => itemNames(item, input).some((value) => normalized === itemKey(value)));
  if (exact.length === 1) return { item: exact[0] };
  function similarity(candidate: CostItem) {
    const requested = normalized.split(" ");
    return Math.max(...itemNames(candidate, input).map((name) => {
      const tokens = itemKey(name).split(" ");
      return requested.filter((token) => tokens.some((value) => value === token || (token.length >= 3 && value.startsWith(token)))).length;
    }));
  }
  const choices = (exact.length ? exact : [...candidates].sort((a,b) => similarity(b) - similarity(a) || a.name.localeCompare(b.name)))
    .slice(0,3).map((item) => item.name);
  return { choices };
}

export function convertCostQuantity(quantity: Decimal.Value, unit: string, base: string, density?: Decimal.Value | null) {
  const entered = normalizeUnit(unit);
  const target = normalizeUnit(base);
  if (entered === target) return new Decimal(quantity);
  const pack = entered.match(/^(?:pack|box)(?:es|s)? of ([1-9]\d{0,5})$/);
  const conversion = units[entered] ?? (pack ? ["each", pack[1]] : undefined);
  const targetUnit = units[target];
  if (!conversion || !targetUnit) throw new Error(`What is the verified conversion from ${unit} to ${base}?`);
  const amount = new Decimal(quantity).mul(conversion[1]);
  if (conversion[0] === targetUnit[0]) return amount.div(targetUnit[1]);
  if (conversion[0] === "ml" && targetUnit[0] === "g" || conversion[0] === "g" && targetUnit[0] === "ml") {
    if (density == null) throw new Error("What is the verified grams-per-millilitre density for this ingredient?");
    return (conversion[0] === "ml" ? amount.mul(density) : amount.div(density)).div(targetUnit[1]);
  }
  throw new Error(`What is the verified conversion from ${unit} to ${base}?`);
}

export function purchaseQuantity(item: CostItem, input: CostInputs, quantity: Decimal.Value, unit: string, name: string) {
  const aliases = input.conversions.filter((entry) => entry.item === item.id && normalizeUnit(entry.unit) === normalizeUnit(unit));
  const conversion = aliases.find((entry) => itemKey(entry.name) === itemKey(name)) ??
    (new Set(aliases.map((entry) => String(entry.factor))).size === 1 ? aliases[0] : undefined);
  return conversion ? new Decimal(quantity).mul(conversion.factor) : convertCostQuantity(quantity, unit, item.unit, item.density);
}

export function weightedAverage(quantity: Decimal.Value, average: Decimal.Value | null, added: Decimal.Value, paid: Decimal.Value) {
  if (new Decimal(quantity).isZero() || average === null) return new Decimal(paid).div(added);
  return new Decimal(quantity).mul(average).plus(paid).div(new Decimal(quantity).plus(added));
}

function colorFor(id: string) {
  let index = 0;
  for (const character of id) index = (index * 31 + character.charCodeAt(0)) % 7;
  return 1 + index;
}

export function calculateProductCosts(input: CostInputs, library: Library): ProductCost[] {
  const versions = new Map(library.versions.map((item) => [item.id,item]));
  const documents = new Map(library.versions.map(({ id, document }) => [id, document]));
  return input.products.map((product) => {
    let now = new Decimal(0), next = new Decimal(0), hasNow = false, hasNext = false;
    const missing = new Set<string>();
    function use(name: string, unit: string, quantity: Decimal | null, kind: CostItem["kind"]) {
      const { item } = matchCostItem(name, input, kind);
      if (!item || !quantity) { missing.add(name); return; }
      let amount;
      try { amount = purchaseQuantity(item, input, quantity, unit, name); }
      catch { missing.add(name + " conversion"); return; }
      if (item.average !== null) { now = now.plus(amount.mul(item.average)); hasNow = true; }
      if (item.latest !== null) { next = next.plus(amount.mul(item.latest)); hasNext = true; }
      if (item.average === null || item.latest === null) missing.add(item.name);
    }
    if (!product.mapping?.parts?.length) missing.add(product.mapping?.flavors ? "Customer flavor allocation" : "Approved recipe mapping");
    for (const { versionId, units } of product.mapping?.parts ?? []) {
      const version = versions.get(versionId);
      if (!version || library.approvals[version.recipe_id] !== versionId || !testedProductionRecipe(version.document)) {
        missing.add(version?.document.name ?? "Approved recipe"); continue;
      }
      const { ingredients } = recipeInputs(version.document, { target: units }, documents);
      for (const { ingredient, measurement } of ingredients) use(ingredient.name, measurement.unit,
        measurement.amount && measurement.upper?.eq(measurement.amount) ? measurement.amount : null, "ingredient");
    }
    if (!product.mapping?.packaging?.length) missing.add("Packaging");
    for (const { name, unit, quantity } of product.mapping?.packaging ?? []) use(name, unit, new Decimal(quantity), "packaging");
    return { id: product.id, name: product.name, price: product.price,
      cost_now: hasNow ? now.toString() : null, cost_next: hasNext ? next.toString() : null,
      margin: product.price && hasNow ? new Decimal(product.price).minus(now.mul(100)).div(product.price).toString() : null,
      missing_ingredients: [...missing], color: colorFor(product.id) };
  });
}

export type PaidCostOrder = { id: string; day: string; buyer: string; total: number; refund: number; feeCents: number | null; paymentVerified: boolean;
  paymentMethod: "cash" | "external" | null; collected: number | null;
  providerLines: { id: string; grossCents?: number | null }[] | null;
  manualLines: { unitCents?: number }[] | null;
  lines: { id: string; label: string; quantity: number; unitCents?: number }[];
  materials: OrderMaterialCost | null };
export type MoneyDay = { date: string; sales: number; costs: number };
export function moneyTotals(orders: PaidCostOrder[], from: string, through: string, products: ProductCost[]) {
  const days = new Map<string, { sales: Decimal; cost: Decimal }>();
  for (let date = from; date <= through; date = addDays(date, 1)) days.set(date, { sales: new Decimal(0), cost: new Decimal(0) });
  const sellers = new Map<string, { name: string; revenue: Decimal; quantity: number }>();
  let sales = new Decimal(0), ingredients = new Decimal(0), packaging = new Decimal(0), fees = new Decimal(0);
  let feeEstimated = false, materialsIncomplete = false, paymentIncomplete = false, orderCount = 0;
  const rows = [];
  for (const order of orders) {
    const day = days.get(order.day);
    if (!day) continue;
    const net = new Decimal(order.collected ?? order.total).minus(order.refund).div(100);
    const ingredientsCents = order.materials?.ingredientsCents ?? order.materials?.knownIngredientCents;
    const packagingCents = order.materials?.packagingCents ?? order.materials?.knownPackagingCents;
    const ingredientCost = new Decimal(ingredientsCents ?? 0).div(100);
    const packageCost = new Decimal(packagingCents ?? 0).div(100);
    const missingFee = order.feeCents === null && order.paymentMethod !== "cash";
    const feeCanEstimate = missingFee && (order.collected !== null || order.paymentMethod === null && order.paymentVerified);
    const orderFee = feeCanEstimate ? new Decimal(order.collected ?? order.total).mul(".029").plus(30).div(100) :
      new Decimal(order.feeCents ?? 0).div(100);
    feeEstimated ||= feeCanEstimate;
    paymentIncomplete ||= !order.paymentVerified || (missingFee && !feeCanEstimate);
    materialsIncomplete ||= order.materials?.materialsCents == null;
    if (net.gt(0)) orderCount++;
    sales = sales.plus(net); ingredients = ingredients.plus(ingredientCost); packaging = packaging.plus(packageCost); fees = fees.plus(orderFee);
    day.sales = day.sales.plus(net);
    day.cost = day.cost.plus(ingredientCost).plus(packageCost).plus(orderFee);
    const lines = order.lines.map((line, index) => {
      const manual = line.unitCents ?? order.manualLines?.[index]?.unitCents;
      const gross = order.providerLines?.find(({ id }) => id === line.id)?.grossCents ??
        (manual != null ? new Decimal(manual).mul(line.quantity).toNumber() : null);
      return { ...line, gross };
    });
    const grossTotal = lines.reduce((sum, line) => sum.plus(line.gross ?? 0), new Decimal(0));
    const [first, ...rest] = order.buyer.trim().split(/\s+/);
    const customer = rest.length ? first + " " + rest.at(-1)?.slice(0,1) + "." : first;
    for (const line of lines) {
      const share = line.gross !== null && grossTotal.gt(0) && lines.every(({ gross }) => gross !== null) ? new Decimal(line.gross).div(grossTotal) : null;
      const revenue = share?.mul(net) ?? null;
      const allocatedFee = share?.mul(orderFee) ?? null;
      const lineCost = order.materials?.lines.find(({ id }) => id === line.id)?.ingredientsCents;
      const cost = lineCost != null && packagingCents != null && (packagingCents === 0 || lines.length === 1)
        ? new Decimal(lineCost).plus(packagingCents).div(100) : null;
      rows.push({ date: order.day, customer, product: line.label, quantity: line.quantity,
        unitPrice: line.gross === null ? null : new Decimal(line.gross).div(100).div(line.quantity).toNumber(),
        revenue: revenue?.toNumber() ?? null, cost: cost?.toNumber() ?? null,
        fee: allocatedFee?.toNumber() ?? null, profit: revenue && cost && allocatedFee ? revenue.minus(cost).minus(allocatedFee).toNumber() : null });
      if (line.gross === null) continue;
      const row = sellers.get(line.label) ?? { name: line.label, revenue: new Decimal(0), quantity: 0 };
      row.revenue = row.revenue.plus(new Decimal(line.gross).div(100)); row.quantity += line.quantity;
      sellers.set(line.label, row);
    }
  }
  const cogs = ingredients.plus(packaging);
  const profit = sales.minus(cogs).minus(fees);
  return { sales: sales.toNumber(), fees: fees.toNumber(), cogs: cogs.toNumber(), ingredients: ingredients.toNumber(), packaging: packaging.toNumber(),
    profit: profit.toNumber(), kept: sales.gt(0) ? profit.div(sales).toNumber() : null, feeEstimated, materialsIncomplete, paymentIncomplete, orderCount,
    days: Array.from(days, ([date, values]) => ({ date, sales: values.sales.toNumber(), costs: values.cost.toNumber() })),
    sellers: [...sellers.values()].sort((a,b) => b.revenue.comparedTo(a.revenue)).map((row) => {
      const product = products.find(({ name }) => itemKey(name) === itemKey(row.name));
      return { ...row, revenue: row.revenue.toNumber(), margin: product?.margin != null ? Number(product.margin) : null,
        color: product?.color ?? colorFor(row.name) };
    }), rows };
}
export function previousMoneyPeriodStart(from: string, through: string) {
  const days = (Date.parse(through) - Date.parse(from)) / 86_400_000 + 1;
  return addDays(from, -days);
}

export function compareMoneyPeriods(orders: PaidCostOrder[], from: string, through: string, products: ProductCost[]) {
  const summary = moneyTotals(orders, from, through, products);
  const previous = moneyTotals(orders, previousMoneyPeriodStart(from, through), addDays(from, -1), []);
  const change = previous.sales === 0 ? null :
    new Decimal(summary.sales).minus(previous.sales).div(previous.sales).toNumber();
  return { summary, change };
}

export type NotebookMoney = ReturnType<typeof moneyTotals>;

export function notebookMoneyCsv({ rows }: NotebookMoney) {
  const format = (value: string | number | null) => {
    if (value == null) return "";
    const cell = typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value);
    return '"' + cell.replace(/"/g, '""') + '"';
  };
  return ["Date,Customer,Product,Quantity,Price,Revenue,Cost snapshot,Fee share,Profit", ...rows.map((row) =>
    [row.date,row.customer,row.product,row.quantity,...[row.unitPrice,row.revenue,row.cost,row.fee,row.profit].map((value) =>
      value === null ? null : new Decimal(value).toFixed(2))].map(format).join(","))].join("\r\n");
}
