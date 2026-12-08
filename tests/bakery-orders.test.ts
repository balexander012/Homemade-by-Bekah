import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import { dashboardAction, easternInput, easternInstant, productionPlan, type Dashboard, type Order, type ProductionBatchProgress } from "../lib/bakery-orders";
import { forecastInventory, type InventorySnapshot } from "../lib/bakery-inventory";
import * as bakeryServer from "../lib/bakery-server";
import { productionSchedule, productionSupplies } from "../lib/bakery-production";
import { beginSquareCheckout, linkedPickup, paymentSnapshot, reconcilePayments, squareOrderBinding, verifySquareEvent } from "../lib/bakery-square";
import type { Library, Recipe } from "../lib/domain";

const recipe: Recipe = { name: "Chocolate cookie", category: "Cookies", description: "", source: "", tags: [],
  status: "Tested", yieldLow: 24, yieldUnit: "cookies",
  ingredients: [{ id: "a", name: "Flour", unit: "cup", quantity: 2, gramsPerUnit: 120, preparation: "" }],
  steps: [{ id: "b", instruction: "Mix.", ingredients: ["a"], kind: "Work" }], equipment: [], prep: [],
  storage: "", freezer: "", notes: "", changeReason: "", exceptions: [], shots: [] };
const version = { id: "version", recipe_id: "recipe", created_at: "2026-12-01", document: recipe };
const library: Library = { versions: [version], approvals: { recipe: "version" }, favorites: [] };
const paid: Order = { id: "paid", buyer: "Example", pickup_at: "2026-12-12T15:00:00Z", status: "paid", test: false,
  total: 2400, refund: 200, refund_reviewed: 0, cancelled_lines: {}, picked_up_at: null,
  items: [{ id: "cookie", label: "Cookie box", quantity: 2, mapping: {
    parts: [{ versionId: "version", units: 6 }], packaging: [{ name: "Cookie box", quantity: 1, unit: "each" }],
  } }] };

it("scales only open paid sales in recipe units, subtracts on-hand stock and keeps ambiguous refunds visible", () => {
  const input: Dashboard = { windows: [], stock: [{ key: '["flour","g"]', quantity: 80, revision: 0 }],
    orders: [{ ...paid, id: "not-paid", status: "paying" }, paid,
      { ...paid, id: "test", test: true }, { ...paid, id: "refunded", status: "refunded", refund: 2400, refund_reviewed: 2400, cancelled_lines: { cookie: 2 } },
      { ...paid, id: "cancelled", cancelled_at: paid.pickup_at }, { ...paid, id: "picked", picked_up_at: paid.pickup_at }] };
  const result = productionPlan(input, library);
  expect(result.groups).toEqual([{ day: "2026-12-12", label: "Cookie box", quantity: 2 }]);
  expect(result.bakes[0]).toMatchObject({ day: "2026-12-12", target: 12, unit: "cookies" });
  expect(result.shortages.find((item) => item.name === "Flour")?.shortage?.toNumber()).toBe(40);
  expect(result.shortages.find((item) => item.name === "Cookie box")?.onHand).toBeNull();
  expect(result.refundReview.map((order) => order.id)).toEqual(["paid"]);
  expect(result.unresolved.map((order) => order.id)).toEqual(["not-paid"]);
  input.orders[1] = { ...paid, cancelled_lines: { cookie: 1 }, refund_reviewed: paid.refund };
  const adjusted = productionPlan(input, library);
  expect(adjusted.groups[0].quantity).toBe(1);
  expect(adjusted.refundReview).toHaveLength(0);
});

it("removes packing supplies already consumed from forecasts while keeping baking demand", () => {
  const recorded: NonNullable<Order["packing"]> = { state: "packed", packedAt: "2026-12-11T20:00:00Z", costCents: 25, supplies: [] };
  const plan = (packing: Order["packing"]) => productionPlan({ windows: [], stock: [],
    orders: [{ ...paid, refund: 0, packing }] }, library);
  expect(plan(undefined).datedDemand.filter((item) => item.kind === "packaging").map((item) => item.quantity.toNumber())).toEqual([2]);
  expect(plan(recorded).datedDemand.map((item) => [item.kind, item.name])).toEqual([["ingredient", "Flour"]]);
  expect(plan(recorded).bakes[0].target).toBe(12);
  expect(plan({ ...recorded, state: "review" }).missing).toContainEqual(expect.stringContaining("Review packaging already used"));
});

it("forecasts scheduled batches and replacement yield once against available inventory", () => {
  const batch = (id: string, target: number, status: ProductionBatchProgress["status"],
    values: Partial<ProductionBatchProgress> = {}): ProductionBatchProgress =>
    ({ id, target, status, scheduled_on: "2026-12-11", actual_yield: null, yield_waste: null, usage_recorded_at: null, ...values });
  const requirement = { line_id: "cookie", version_id: version.id, needs_review: false, units_required: 12, batches: [
    batch("baked", 8, "complete", { actual_yield: 8, yield_waste: 1, usage_recorded_at: "2026-12-10T20:00:00Z" }),
    batch("scheduled", 3, "planned"),
    batch("mixed", 1, "active", { usage_recorded_at: "2026-12-11T20:00:00Z" }),
    batch("old", 2, "canceled"),
  ] };
  const input: Dashboard = { orders: [{ ...paid, refund: 0, production: [requirement] }], windows: [], stock: [],
    batchCommitments: [{ batchId: "scheduled", itemId: "flour", day: "2026-12-11", quantity: 30 },
      { batchId: "unrelated-needs-review", itemId: "flour", day: "2026-12-10", quantity: 15 }] };
  const plan = productionPlan(input, library);
  expect(plan.bakes).toMatchObject([{ target: 12, complete: 7, planned: 3, active: 1, unplanned: 1, review: false }]);
  expect(plan.datedDemand.filter((row) => row.kind === "ingredient").map((row) => [row.day, row.quantity.toNumber()]))
    .toEqual([["2026-12-12", 10], ["2026-12-11", 30]]);
  expect(plan.otherCommitments.map((row) => row.quantity.toNumber())).toEqual([15]);
  const inventory: InventorySnapshot = {
    items: [{ id: "flour", name: "Flour", kind: "ingredient", base_unit: "g", quantity: 50, minimum_quantity: 0, revision: 0,
      reserved: 45, preferred_brand: null, preferred_store: null, pack_base_quantity: null, pack_label: null,
      last_counted_at: null, last_movement_at: null, legacy_key: null, last_purchase: null }],
    conversions: [{ name: "flour", unit: "g", item_id: "flour", base_per_unit: 1 }], legacy: [],
  };
  const forecast = forecastInventory(plan.datedDemand, inventory, { otherCommitments: plan.otherCommitments });
  expect(forecast.shopping.map((row) => [row.day, row.amount.toNumber()])).toEqual([["2026-12-12", 5]]);
  requirement.needs_review = true;
  const revised = productionPlan(input, library);
  expect(revised.datedDemand.map((row) => row.kind)).toEqual(["packaging"]);
  expect(revised.otherCommitments.map((row) => row.quantity.toNumber())).toEqual([30, 15]);
  expect(revised.bakes[0].review).toBe(true);
});

it("includes only explicitly confirmed manual pickups in the unpaid bake plan", () => {
  const draft: Order = { ...paid, id: "unconfirmed-manual", status: "held", refund: 0 };
  const confirmed: Order = { ...draft, id: "confirmed-manual", manual_confirmed_at: "2026-12-07T12:00:00Z" };
  const canceled = { ...confirmed, id: "canceled-manual", cancelled_at: "2026-12-07T13:00:00Z" };
  const plan = productionPlan({ orders: [draft, confirmed, canceled], windows: [], stock: [] }, library);
  expect(plan.orders.map((order) => order.id)).toEqual([confirmed.id]);
  expect(plan.orders[0].status).toBe("held");
  expect(plan.bakes[0].target).toBe(12);
});

it("flags missing mixed allocation and unapproved recipe baselines", () => {
  const result = productionPlan({ windows: [], stock: [], orders: [{ ...paid, items: [
    ...paid.items, { id: "jar", label: "Mixed jar", quantity: 1, mapping: null },
  ] }] }, { ...library, approvals: {} });
  expect(result.bakes).toHaveLength(0);
  expect(result.missing).toContain("Mixed jar needs a recipe, yield unit, and flavor allocation.");
  expect(result.missing).toContain("Chocolate cookie needs an approved, tested recipe with an exact yield.");
});

it("forecasts exactly three cookies of each verified flavor and one carton per priced box", () => {
  const second = { ...version, id: "m-and-m", recipe_id: "m-and-m-recipe", document: {
    ...recipe, name: "Regular M&M cookies",
    ingredients: [{ ...recipe.ingredients[0], name: "Flour" }, { ...recipe.ingredients[0], name: "Regular M&M’s" }],
  } };
  const box = { ...paid.items[0], cookieAllocation: { "chocolate chip": 3, "m&m": 3 }, mapping: {
    parts: [{ flavor: "chocolate chip", versionId: version.id, units: 3 }, { flavor: "m&m", versionId: second.id, units: 3 }],
    packaging: [{ name: "Six-cookie carton", quantity: 1, unit: "each" }],
  } };
  const recipes = { ...library, versions: [version, second], approvals: { ...library.approvals, [second.recipe_id]: second.id } };
  const plan = (line: Order["items"][number], local = recipes) => productionPlan({ windows: [], stock: [], orders: [{ ...paid, items: [line] }] }, local);
  const result = plan(box);
  expect(result.bakes.map(({ target }) => target)).toEqual([6, 6]);
  expect(result.shortages.find(({ name }) => name === "Six-cookie carton")?.amount.toNumber()).toBe(2);
  expect(result.shortages.find(({ name }) => name === "Flour")?.amount.toNumber()).toBe(120);
  expect(plan({ ...box, mapping: { ...box.mapping, parts: box.mapping.parts.slice(0, 1) } }).shortages).toEqual([]);
  expect(plan({ ...box, cookieAllocation: {} }).shortages).toEqual([]);
  expect(plan({ ...box, mapping: { ...box.mapping, productionApproved: true } }, { ...recipes, approvals: {} })
    .bakes.map(({ target }) => target)).toEqual([6, 6]);
  const testingVersion = { ...second, document: { ...second.document, status: "Ready for Testing" as const } };
  expect(plan(box, { ...recipes, versions: [version, testingVersion] }).bakes).toMatchObject([{ versionId: version.id }]);
});

it("groups matching Square flavors by pickup day and accepts exact Square line IDs for refunds", () => {
  const mixedBox = { ...paid.items[0], id: "Square_A", label: "Cookie box · 4 chocolate chip, 2 espresso", quantity: 1 };
  const orders = [
    { ...paid, items: [mixedBox] },
    { ...paid, id: "second", items: [{ ...mixedBox, id: "Square_B", quantity: 2 }] },
    { ...paid, id: "different-flavors", pickup_at: "2026-12-12T16:00:00Z", items: [{ ...mixedBox, id: "Square_C", label: "Cookie box · 6 espresso" }] },
    { ...paid, id: "next-day", pickup_at: "2026-12-13T15:00:00Z", items: [{ ...mixedBox, id: "Square_D" }] },
  ];
  expect(productionPlan({ orders, windows: [], stock: [] }, library).groups).toEqual([
    { day: "2026-12-12", label: mixedBox.label, quantity: 3 },
    { day: "2026-12-12", label: "Cookie box · 6 espresso", quantity: 1 },
    { day: "2026-12-13", label: mixedBox.label, quantity: 1 },
  ]);
  expect(dashboardAction.safeParse({ action: "resolve_refund", orderId: "00000000-0000-4000-8000-000000000001",
    refund: 200, cancelled: { Square_A: 1 } }).success).toBe(true);
});

it("forecasts jars from their confirmed packing count and one flavor's measured dough basis", () => {
  const mini = { ...version, document: { ...recipe, name: "Mini M&M fixture", yieldLow: 33, yieldHigh: 34,
    doughYield: { batchGrams: 300, portionGrams: 9 } } };
  const jar = { id: "sample-jar", label: "16 oz Mini Cookie Jars · Flavor: M&M", quantity: 3, miniJarFlavor: "m&m", mapping: {
    parts: [{ versionId: version.id, units: 15, flavor: "m&m" }],
    packaging: [{ name: "16 oz mason jar", quantity: 1, unit: "each" }],
  } };
  const plan = (line: Order["items"][number]) => productionPlan({ stock: [], windows: [],
    orders: [{ ...paid, items: [line] }] }, { ...library, versions: [mini] });
  expect(plan(jar).bakes[0].target).toBe(45);
  expect(plan(jar).shortages.find(({ name }) => name === "Flour")?.amount.toNumber()).toBe(324);
  expect(plan(jar).shortages.find(({ name }) => name === "16 oz mason jar")?.amount.toNumber()).toBe(3);
  expect(plan({ ...jar, miniJarFlavor: "" }).shortages).toHaveLength(0);
  expect(plan({ ...jar, miniJarFlavor: "chocolate chip" }).shortages).toHaveLength(0);
  const supplies = productionSupplies(mini.document, 45, {
    items: [{ id: "flour", name: "Flour", kind: "ingredient", base_unit: "g", quantity: 1000, revision: 0,
      minimum_quantity: 0, reserved: 0, preferred_brand: null, preferred_store: null, pack_base_quantity: null,
      pack_label: null, last_counted_at: null, last_movement_at: null, legacy_key: null, last_purchase: null }],
    conversions: [{ name: "flour", unit: "g", item_id: "flour", base_per_unit: 1 }], legacy: [],
  });
  expect(supplies.supplies).toEqual([{ item: "flour", quantity: "324.000000" }]);
});

it("uses the measured master in shopping, prep scheduling and batch reservations", () => {
  const master: Recipe = { ...recipe, name: "Master dough", batchWeightGrams: 1006,
    prep: [{ title: "Prepare base", daysBefore: 2 }],
    ingredients: [{ ...recipe.ingredients[0], quantity: 330, unit: "g", gramsPerUnit: undefined }] };
  const flavor: Recipe = { ...recipe, prep: [{ title: "Add chocolate", daysBefore: 1 }],
    ingredients: [{ ...recipe.ingredients[0], name: "Master dough", quantity: 0.503, unit: "kg", gramsPerUnit: undefined,
      subrecipeVersionId: "master" }] };
  const versions = [{ ...version, document: flavor }, { ...version, id: "master", recipe_id: "dough", document: master }];
  const plan = productionPlan({ orders: [paid], windows: [], stock: [] }, { ...library, versions });
  expect(plan.shortages.map((item) => [item.name, item.amount.toNumber()])).toEqual(
    expect.arrayContaining([["Flour", 82.5], ["Cookie box", 2]]));
  expect(plan.shortages).toHaveLength(2);
  const requirement = { id: "req", order_id: paid.id, line_id: "cookie", version_id: version.id,
    pickup_at: paid.pickup_at, units_required: 12, needs_review: false, revision: 0, batches: [] };
  expect(productionSchedule([requirement], versions)[0].prep).toEqual([
    { title: "Prepare base · Master dough", day: "2026-12-09" },
    { title: "Add chocolate", day: "2026-12-11" },
  ]);
  const supplies = productionSupplies(flavor, 12, {
    items: [{ id: "flour", name: "Flour", kind: "ingredient", base_unit: "g", quantity: 1000, revision: 0,
      minimum_quantity: 0, reserved: 0, preferred_brand: null, preferred_store: null, pack_base_quantity: null,
      pack_label: null, last_counted_at: null, last_movement_at: null, legacy_key: null, last_purchase: null }],
    conversions: [{ name: "flour", unit: "g", item_id: "flour", base_per_unit: 1 }], legacy: [],
  }, new Map([["master", master]]));
  expect(supplies).toEqual({ supplies: [{ item: "flour", quantity: "82.500000" }], unknownSupplies: [] });
});

it("uses Eastern Friday and Saturday times independently of device time zone", () => {
  const cutoff = easternInstant("2026-12-10T20:00");
  expect(cutoff).toBe("2026-12-11T01:00:00.000Z");
  expect(easternInput("2026-12-12T15:00:00Z")).toBe("2026-12-12T10:00");
  expect(() => easternInstant("2027-03-14T02:30")).toThrow("daylight-saving");
  expect(() => easternInstant("2027-11-07T01:30")).toThrow("daylight-saving");
});

it("reuses a recent reconciliation when the dashboard is opened again", async () => {
  const rpc = vi.spyOn(bakeryServer, "bakeryRpc").mockResolvedValue(new Date().toISOString());
  try {
    await expect(reconcilePayments({ automatic: true })).resolves.toBe(0);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("bakery_reconcile_checkpoint", { p_until: null });
  } finally {
    rpc.mockRestore();
  }
});

it("recovers changed pickups on every Square page before saving the reconciliation checkpoint", async () => {
  vi.stubEnv("BAKERY_SQUARE_MODE", "sandbox");
  vi.stubEnv("BAKERY_SQUARE_ACCESS_TOKEN", "fixture-square");
  vi.stubEnv("BAKERY_SQUARE_LOCATION_ID", "bakery");
  vi.stubEnv("BAKERY_ENABLE_SQUARE_WORK_QUEUE", "1");
  const checkpoint = new Date().toISOString();
  const rpc = vi.spyOn(bakeryServer, "bakeryRpc").mockResolvedValueOnce(checkpoint).mockResolvedValue("queued");
  const request = vi.fn()
    .mockImplementationOnce(() => Response.json({ payments: [] }))
    .mockImplementationOnce(() => Response.json({ order_entries: [
      { order_id: "pickup-one", location_id: "bakery" }, { order_id: "outside", location_id: "another" },
    ], cursor: "next-page" }))
    .mockImplementationOnce(() => Response.json({ order_entries: [{ order_id: "pickup-two", location_id: "bakery" }] }));
  vi.stubGlobal("fetch", request);
  try {
    await expect(reconcilePayments()).resolves.toBe(0);
    const lookup = JSON.parse(request.mock.calls[1][1].body);
    expect(lookup).toMatchObject({ return_entries: true, location_ids: ["bakery"], query: {
      filter: { fulfillment_filter: { fulfillment_types: ["PICKUP"] }, date_time_filter: { updated_at: {
        start_at: new Date(Date.parse(checkpoint) - 3600000).toISOString(), end_at: expect.any(String),
      } } }, sort: { sort_field: "UPDATED_AT", sort_order: "ASC" },
    } });
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ ...lookup, cursor: "next-page" });
    expect(rpc.mock.calls).toEqual([
      ["bakery_reconcile_checkpoint", { p_until: null }],
      ...["pickup-one", "pickup-two"].map((id) => ["bakery_queue_square_work", {
        p_environment: "sandbox", p_kind: "order", p_reference: id, p_event: null, p_recheck: true,
      }]),
      ["bakery_reconcile_checkpoint", { p_until: lookup.query.filter.date_time_filter.updated_at.end_at }],
    ]);
  } finally {
    rpc.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("verifies raw Square event signatures and only links a configured location and stored reference", () => {
  const key = "test-key";
  const url = "https://staging.example.test/api/bakery/square";
  const raw = '{"event_id":"fake"}';
  const signature = createHmac("sha256", key).update(url + raw).digest("base64");
  expect(verifySquareEvent(raw, signature, url, key)).toBe(true);
  expect(verifySquareEvent(raw + " ", signature, url, key)).toBe(false);
  const input = { id: "test_payment", location_id: "location", reference_id: "00000000-0000-4000-8000-000000000001",
    updated_at: "2026-12-12T15:00:00Z", status: "COMPLETED" as const,
    amount_money: { amount: 200, currency: "USD" as const }, refunded_money: { amount: 100, currency: "USD" as const } };
  expect(paymentSnapshot(input, "other")).toBeNull();
  expect(paymentSnapshot(input, "location", "other-id")).toBeNull();
  expect(paymentSnapshot(input, "location")).toMatchObject({ data: { status: "paid", amount: 200, refund: 100 } });
});

it("links a legacy checkout by its Square order, tender, application and location", () => {
  const amount = { amount: 1000, currency: "USD" as const };
  const payment = { id: "square_payment", order_id: "square_order", location_id: "bakery",
    application_details: { application_id: "sandbox-checkout" }, status: "COMPLETED" as const,
    updated_at: "2026-12-07T17:59:36.777Z", amount_money: amount };
  const order = { id: "square_order", location_id: "bakery", total_money: amount,
    line_items: [{ uid: "line-1", name: "Traditional Cookie Box (6)", quantity: "1", note: "4 × Chocolate Chip, 2 × Chocolate Espresso" }],
    fulfillments: [{ type: "PICKUP", pickup_details: { pickup_at: "2026-12-12T18:45:00.000Z",
      recipient: { display_name: "Sandbox Buyer" } } }], tenders: [{ payment_id: payment.id, amount_money: amount }] };
  const result = linkedPickup(payment, order, "bakery", "sandbox-checkout", true);
  expect(result?.order).toMatchObject({ buyer: "Sandbox Buyer", email: null, pickup: "2026-12-12T18:45:00.000Z", test: true,
    items: [{ label: "Traditional Cookie Box (6) · 4 × Chocolate Chip, 2 × Chocolate Espresso", quantity: 1, mapping: null,
      cookieAllocation: { "chocolate chip": 4, "chocolate espresso": 2 } }] });
  expect(linkedPickup({ ...payment, refunded_money: amount }, order, "bakery", "sandbox-checkout", true)?.id).toBe(result?.id);
  expect(linkedPickup(payment, order, "bakery", "wrong-app", true)).toBeNull();
  expect(linkedPickup(payment, { ...order, tenders: [{ payment_id: "wrong", amount_money: amount }] }, "bakery", "sandbox-checkout", true)).toBeNull();
  expect(linkedPickup({ ...payment, status: "FAILED" }, order, "bakery", "sandbox-checkout", true)).toBeNull();
  const mismatched = linkedPickup({ ...payment, customer_id: "payment_customer" }, { ...order, customer_id: "order_customer" },
    "bakery", "sandbox-checkout", false);
  expect(mismatched?.providerDetails.customerId).toBeNull();
  const matched = linkedPickup({ ...payment, customer_id: "matching_customer" }, { ...order, customer_id: "matching_customer" },
    "bakery", "sandbox-checkout", false);
  expect(matched?.providerDetails.customerId).toBe("matching_customer");
});

it("binds the exact unpaid Square order and its selected lines from the configured environment", async () => {
  const reference = "00000000-0000-4000-8000-000000000001";
  const amount = { amount: 1000, currency: "USD" as const };
  const line = { uid: "line-1", name: "Traditional Cookie Box (6)", quantity: "1", catalog_object_id: "variation-1",
    base_price_money: amount, note: "3 × Chocolate Chip, 3 × M&M" };
  const pickup = { type: "PICKUP", uid: "pickup-1", pickup_details: { pickup_at: "2026-12-12T15:00:00Z",
    recipient: { display_name: "Sandbox Buyer" } } };
  const order = { id: "order-1", reference_id: reference, location_id: "bakery", state: "OPEN", total_money: amount,
    line_items: [line], fulfillments: [pickup] };
  const fingerprint = { "line-1": ["variation-1", 1, 1000, line.note] };
  const parse = (input: unknown) => squareOrderBinding(input, order.id, reference, "bakery");
  expect(parse(order)).toMatchObject({ unpaid: true, fulfillment: "pickup-1", lines: fingerprint });
  expect(parse({ ...order, id: "other" })).toBeNull();
  expect(parse({ ...order, reference_id: "other" })).toBeNull();
  expect(parse({ ...order, location_id: "other" })).toBeNull();
  expect(parse({ ...order, line_items: [line, line] })).toBeNull();
  expect(parse({ ...order, line_items: [{ ...line, modifiers: [{ uid: "modifier-1" }] }] })).toBeNull();
  expect(parse({ ...order, fulfillments: [{ ...pickup, state: "CANCELED" }] })).toBeNull();
  expect(parse({ ...order, tenders: [{ payment_id: "payment-1", amount_money: amount }] })?.unpaid).toBe(false);

  const provider = vi.fn(async () => Response.json({ order }));
  const rpc = vi.spyOn(bakeryServer, "bakeryRpc").mockResolvedValue({ status: "paying" });
  vi.stubEnv("BAKERY_SQUARE_ACCESS_TOKEN", "fixture");
  vi.stubEnv("BAKERY_SQUARE_LOCATION_ID", "bakery");
  vi.stubEnv("BAKERY_SQUARE_CHECKOUT_APP_ID", "fixture-app");
  vi.stubEnv("BAKERY_SQUARE_MODE", "sandbox");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubGlobal("fetch", provider);
  try {
    await expect(beginSquareCheckout(reference, order.id)).resolves.toEqual({ status: "paying" });
    expect(provider).toHaveBeenCalledWith("https://connect.squareupsandbox.com/v2/orders/order-1",
      expect.objectContaining({ cache: "no-store" }));
    expect(rpc).toHaveBeenCalledWith("bakery_bind_square_checkout", { p_id: reference,
      p_data: expect.objectContaining({ id: order.id, application: "fixture-app", environment: "sandbox", lines: fingerprint }) });
    vi.stubEnv("VERCEL_ENV", "production");
    await expect(beginSquareCheckout(reference, order.id)).rejects.toThrow("cannot use Square Sandbox in Production");
    expect(provider).toHaveBeenCalledTimes(1);
  } finally {
    rpc.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("normalizes mixed-box flavor order and rejects ambiguous text or incomplete allocations", async () => {
  const { squareSelection } = await import("../lib/bakery-square-selections");
  const box = { name: "Traditional Cookie Box (6)", catalog_object_id: "variation" };
  const first = squareSelection({ ...box, note: "2 × Espresso, 4 × Chocolate Chip" });
  expect(first?.allocation).toEqual([["chocolate chip", 4], ["espresso", 2]]);
  expect(squareSelection({ ...box, note: "4 × Chocolate Chip, 2 × Espresso" })?.signature).toBe(first?.signature);
  expect(squareSelection({ ...box, note: "3 × Chocolate Chip, 3 × Espresso" })?.signature).not.toBe(first?.signature);
  expect(squareSelection({ ...box, note: "2 × Espresso" })).toBeNull();
  expect(squareSelection({ ...box, note: "Please add extra cookies" })).toBeNull();
});
