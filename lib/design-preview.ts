import type { InventoryItem, InventorySnapshot } from "./bakery-inventory";
import type { FinanceSummary } from "./bakery-finance";
import { easternInstant, stockKey, type CheckoutCatalogItem, type Dashboard, type Order, type PublicAvailability } from "./bakery-orders";
import { addDays, blankRecipe, easternDate, newSession, type Entry, type Library, type Version } from "./domain";

// Used only by the isolated, local-demo build. All names and records are fictional.
export const kitchenPreview = process.env.NEXT_PUBLIC_BAKERY_DESIGN_PREVIEW === "1";
const id = (number: number) => "8db8c421-1b92-4c8f-b396-" + String(number).padStart(12, "0");

const products = [
  { name: "Classic sourdough", category: "Bread", yield: 2, unit: "loaves", ingredient: "Bread flour", quantity: 960, first: "Mix the flour and water into a shaggy dough.", second: "Cover and rest the dough." },
  { name: "Chocolate Chip cookies", category: "Cookies", yield: 24, unit: "cookies", ingredient: "Butter", quantity: 224, first: "Cream the softened butter until smooth.", second: "Cover and chill the dough." },
  { name: "Cinnamon rolls", category: "Other baked goods", yield: 12, unit: "rolls", ingredient: "All-purpose flour", quantity: 500, first: "Mix the dough until the flour is incorporated.", second: "Cover and proof the shaped rolls." },
  { name: "Birthday Cake cookies", category: "Cookies", yield: 24, unit: "cookies", ingredient: "All-purpose flour", quantity: 330, first: "Fold in the flour and stop once combined.", second: "Chill the shaped dough." },
];

const versions: Version[] = products.map((entry, i) => ({
  id: id(i + 1), recipe_id: id(i + 20), created_at: "2026-11-30T16:00:00Z",
  document: { ...blankRecipe(entry.name), category: entry.category, status: "Tested",
    source: "Fictional workflow preview", description: "Sample recipe for reviewing the kitchen workspace.",
    yieldLow: entry.yield, yieldUnit: entry.unit,
    ingredients: [{ id: id(i + 40), name: entry.ingredient, quantity: entry.quantity, unit: "g", preparation: "" }],
    steps: [{ id: id(i + 60), instruction: entry.first, ingredients: [id(i + 40)], kind: "Work" },
      { id: id(i + 80), instruction: entry.second, ingredients: [], kind: "Rest", minutes: 30 },
      { id: id(i + 90), instruction: "Bake until the surface is evenly golden.", ingredients: [], kind: "Oven", minutes: 12, temperature: 350 }],
    equipment: ["Mixing bowl", "Kitchen scale"], shots: ["Finished batch", "Close-up"],
  },
}));

export function designWorkspace(): { records: Entry[]; library: Library } {
  const today = easternDate();
  const selected = [{ versionId: id(3), target: 12 }, { versionId: id(2), target: 24 }];
  const session = newSession("Morning bake", today, selected);
  session.recipes[0].completed = [id(62)];
  session.timers = [{ id: id(125), versionId: id(3), stepId: id(82), label: "Proofing", start: Date.now(), deadline: Date.now() + 1_458_000, cancelled: false }];
  const records: Entry[] = [
    { id: id(126), kind: "session", revision: 0, document: session },
    { id: id(127), kind: "task", revision: 0, document: { date: today, title: "Label cookie boxes", section: "Wrap Up", status: "Open" } },
    { id: id(128), kind: "event", revision: 0, document: { date: addDays(today, 1), title: "Shape sourdough",
      start: "08:30", category: "Customer order production", status: "Scheduled", notes: "", recipes: [{ versionId: id(1), target: 2 }],
      recurrence: "None", excludedDates: [] } },
  ];
  return { records, library: { versions, favorites: [id(2)], approvals: Object.fromEntries(versions.map((version) => [version.recipe_id, version.id])) } };
}

export function designDashboard(today: string, pickupDay: boolean): { data: Dashboard; availability: PublicAvailability } {
  const date = (days: number) => addDays(today, days);
  const pickup = (days: number, time: string) => easternInstant(date(days) + "T" + time);
  const order = (reference: number, buyer: string, days: number, at: string, total: number, choices: [number, number][]): Order => {
    const daysUntilPickup = pickupDay ? Math.max(0, days - 1) : days;
    const lines = choices.map(([kind, count], index) => ({
      id: "preview-" + reference + "-" + index,
      label: products[kind - 1].name, quantity: count,
      mapping: { parts: [{ versionId: id(kind), units: 1 }], packaging: [{ name: kind === 1 ? "Bread bag" : "Bakery carton", quantity: 1, unit: "each" }] },
    }));
    return { id: id(300 + reference), buyer, window_id: id(299), pickup_at: pickup(daysUntilPickup, at),
      status: "paid", total, refund: 0, refund_reviewed: 0, test: false, cancelled_lines: {}, picked_up_at: null,
      items: lines, production: lines.map((line, index) => ({ line_id: line.id, version_id: line.mapping.parts[0].versionId,
        units_required: line.quantity, needs_review: false, batches: [{ id: id(450 + reference * 10 + index), status: "planned",
          target: line.quantity, scheduled_on: date(Math.max(0, daysUntilPickup - 1)), actual_yield: null, yield_waste: null, usage_recorded_at: null }] })),
    };
  };
  const confirmed = [
    order(1, "Sarah M.", 1, "10:00", 3200, [[1, 2], [2, 12]]),
    order(2, "Emilie R.", 1, "10:15", 1800, [[3, 4]]),
    order(3, "Jules T.", 2, "11:30", 2400, [[2, 6], [4, 6]]),
    order(4, "Avery L.", 3, "13:15", 3600, [[1, 2], [4, 12]]),
  ];
  confirmed[0].kitchen_state = "ready";
  confirmed[1].kitchen_state = "preparing";
  const done = order(6, "Alex W.", -1, "16:00", 1200, [[1, 1]]);
  done.picked_up_at = done.pickup_at;
  done.window_id = undefined;
  const followup = order(5, "Morgan C.", 4, "10:30", 1200, [[4, 1]]);
  followup.items[0].mapping = null;
  followup.production = [];
  const slots = confirmed.map(({ pickup_at }) => pickup_at);
  return {
    availability: { open: true, id: id(299), label: "Weekend pickup", closesAt: pickup(1, "11:00"),
      slots, variants: products.map(({ name }, i) => ({ id: id(i + 1), label: name, price: 1200, available: true })) },
    data: { windows: [], orders: [...confirmed, followup, done], stock: [
      { key: stockKey("Bread flour", "g"), quantity: 320, revision: 0 },
      { key: stockKey("Butter", "g"), quantity: 200, revision: 0 },
      { key: stockKey("All-purpose flour", "g"), quantity: 300, revision: 0 },
    ], batchCommitments: [] },
  };
}

export function designFinance(from: string, through: string): FinanceSummary {
  const dates = [0, 1, 4, 8, 9, 13, 15, 20, 24];
  const amounts = [3600, 8400, 7200, 12400, 4800, 14600, 6200, 9800, 5600];
  const activity = dates.map((days, i) => ({ day: addDays(through, -days), charged: amounts[i], refunded: i === 1 ? 2400 : 0 }))
    .filter(({ day }) => day >= from).reverse();
  return {
    activity: { days: activity, recent: activity.slice(-6).reverse().flatMap(({ day, charged, refunded }) => [
      { kind: "sale" as const, id: day, at: day + "T20:00:00Z", cents: charged },
      ...(refunded ? [{ kind: "refund" as const, id: day, at: day + "T16:00:00Z", cents: refunded }] : []),
    ]).slice(0, 8) },
    square: { payments: activity.length, collected: activity.reduce((sum, row) => sum + row.charged, 0),
      tax: null, tips: null, discounts: null, fees: null, taxMissing: activity.length,
      feeMissing: activity.length, refundTotalOnPaymentCohort: activity.reduce((sum, row) => sum + row.refunded, 0) },
    refunds: { count: activity.filter(({ refunded }) => refunded > 0).length, refunded: activity.reduce((sum, row) => sum + row.refunded, 0), feeAdjustments: null },
    unmatchedRefunds: 0, undatedPayments: 0, missingPaymentRecords: 0, manual: {}, entries: [],
    inventoryPurchases: { total: null, unpriced: 0 }, productSalesTruncated: false,
    productSales: activity.map(({ day, charged }, i) => ({ payment: day, fees: null, lines: [{
      id: day, name: products[i % 3].name, quantity: i + 1, grossCents: charged,
      variationId: ["WFOEG47RZMFZ7O6ZQ5TYVMU2", "E7LLQIG47M4LY5AOT3V6NYML", "CZDY75PL664V52LT5Z7QJGSM"][i % 3],
    }] })),
  };
}

export function designStock(day: string): InventorySnapshot {
  const items: InventoryItem[] = [
    { name: "Bread flour", quantity: 320, minimum: 1000, reserve: 0, pack: 2270, cents: 599 },
    { name: "Butter", quantity: 200, minimum: 225, reserve: 60, pack: 454, cents: 549 },
    { name: "All-purpose flour", quantity: 300, minimum: 700, reserve: 0, pack: 2270, cents: 489 },
    { name: "Bread bag", quantity: 6, minimum: 6, reserve: 1, pack: 15, cents: 499, packaging: true },
    { name: "Bakery carton", quantity: 30, minimum: 10, reserve: 4, pack: 25, cents: 1499, packaging: true },
    { name: "Vanilla extract", quantity: null, minimum: 100, reserve: 0, pack: 120, cents: 875 },
  ].map((row, index) => {
    const unit = row.packaging ? "each" : "g";
    return { id: id(700 + index), name: row.name, kind: row.packaging ? "packaging" : "ingredient", base_unit: unit, quantity: row.quantity,
      revision: 0, minimum_quantity: row.minimum, reserved: row.reserve, preferred_brand: null,
      preferred_store: row.packaging ? "Packaging supplier" : "Grocery store", pack_base_quantity: row.pack, pack_label: null,
      last_counted_at: null, last_movement_at: null, legacy_key: stockKey(row.name, unit),
      last_purchase: { quantity: row.pack, costCents: row.cents, at: day + "T12:00:00Z" } };
  });
  const conversions = items.map(({ id: item_id, name, base_unit: unit }) =>
    ({ item_id, name: name.toLowerCase(), unit, base_per_unit: 1 }));
  return { items, conversions, legacy: [], demand: designDashboard(day, false).data };
}


export const designCatalog: CheckoutCatalogItem[] = [
  { id: "jumbo-chocolate-chip", label: "Chocolate Chip" },
  { id: "classic-cinnamon-rolls", label: "Traditional Cinnamon Rolls" },
  { id: "smores", label: "S’mores" },
  { id: "classic-sourdough", label: "Classic Sourdough" },
  { id: "mini-cookie-jar", label: "Mini Cookie Jar" },
  { id: "chocolate-espresso-cookie", label: "Chocolate Espresso" },
].map(({ id, label }) => ({ id, label, square_variation_id: "", selection_size: 0, flavors: {}, active: true, revision: 0 }));
