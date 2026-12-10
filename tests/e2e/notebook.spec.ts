import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { addDays, blankRecipe, easternDate, type Step } from "../../lib/domain";
import { compareMoneyPeriods, type PaidCostOrder } from "../../lib/notebook-costs";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const workspace = id(1);
const version = id(2);
const session = id(3);
const actor = id(4);
const order = id(5);
const step = id(6);
const butter = id(7);
const task = id(8);
const shopping = id(9);
const today = easternDate();
const pickup = addDays(today,1) + "T16:00:00Z";
const user = { id: actor, email: "owner@example.test", role: "authenticated", aud: "authenticated", app_metadata: {}, user_metadata: {} };
const recipes = ["Classic sandwich loaf","Cinnamon rolls","Chocolate chip cookies","Lemon blueberry cake"].map((name,index) => ({
  id: index ? id(10 + index) : version, recipe_id: id(21 + index), created_at: today + "T12:00:00Z",
  document: { ...blankRecipe(name), status: "Tested", category: ["Sourdough","Cinnamon rolls and sweet rolls","Cookies","Cakes"][index],
    yieldLow: index ? 12 : 2, yieldUnit: index ? "pieces" : "loaves",
    equipment: ["Digital scale", "Mixing bowl"], ingredients: [{ id: butter, name: "Unsalted butter", quantity: 115, unit: "g", preparation: "" }],
    steps: [{ id: step, instruction: "Weigh the butter and let it soften before mixing.", kind: "Work" as const, ingredients: [butter] }] },
}));
const windowId = id(30);
const availability = { open: true, id: windowId, slots: [pickup], variants: [{ id: "loaf", label: "Classic sandwich loaf", price: 1800, available: true }],
  closesAt: addDays(today,1) + "T13:00:00Z" };
const mapping = { parts: [{ versionId: version, units: 1 }], packaging: [{ name: "Bread bag", quantity: 1, unit: "each" }] };
const buyer = "Example Customer";
const orderRow = { id: order, buyer, pickup_at: pickup, placed_at: new Date().toISOString(), status: "paid", test: false,
  picked_up_at: null, refund: 0, refund_reviewed: 0, cancelled_lines: {}, total: 3600, kitchen_state: "ready", kitchen_revision: 1,
  items: [{ id: "loaf", label: "Classic sandwich loaf", quantity: 2, mapping }],
  production: [{ line_id: "loaf", version_id: version, units_required: 2, needs_review: false, batches: [{
    id: id(24), status: "planned", target: 2, scheduled_on: today, actual_yield: null, yield_waste: null, usage_recorded_at: null,
  }] }] };
const materials = { ingredientsCents: 300, knownIngredientCents: 300, packagingCents: 50, knownPackagingCents: 50,
  materialsCents: 350, issues: [], lines: [{ id: "loaf", label: "Classic sandwich loaf", units: 2, ingredientsCents: 300 }] };
const sold = [0, 2, 8, 14, 22].map((offset,index): PaidCostOrder => ({
  id: id(100 + index), day: addDays(today,-offset), buyer, collected: [3600,7200,9000,14400,18000][index], total: [3600,7200,9000,14400,18000][index], refund: 0,
  paymentMethod: null, feeCents: 120, paymentVerified: true, providerLines: [{ id: "loaf", grossCents: [3600,7200,9000,14400,18000][index] }],
  manualLines: null, lines: orderRow.items, materials,
}));
const products = [{ id: "loaf", name: "Classic sandwich loaf", price: 1800, cost_now: "2.5", cost_next: "2.7", margin: ".861", missing_ingredients: [], color: 1 }];
const items = [{ id: butter, name: "Unsalted butter", kind: "ingredient", base_unit: "g", revision: 1, minimum_quantity: 200, reserved: 0,
  quantity: 170, preferred_store: "Grocery store", pack_base_quantity: 453, pack_label: "1 lb", last_purchase: { quantity: 453, costCents: 549, at: today + "T12:00:00Z" } }];
function dashboard(picked: boolean) {
  return { data: { orders: [{ ...orderRow, picked_up_at: picked ? pickup : null }], stock: [],
    windows: [{ id: windowId, label: "Weekly orders", state: "open", opens_at: today + "T12:00:00Z", closes_at: availability.closesAt,
      revision: 1, email: "sent", variants: [{ ...availability.variants[0], capacity: 20, sold_out: false, mapping }], slots: [{ pickup_at: pickup, capacity: 9 }] }] },
    canManageOrdering: true, canSendOrderEmail: true, canManageProductPhotos: true,
    checkoutCatalog: [{ id: "loaf", label: "Classic sandwich loaf", square_variation_id: "fixture", selection_size: 0, flavors: {}, active: true, revision: 1 }],
    scheduledEmail: [{ window: windowId, kind: "orders_closing", sendAt: availability.closesAt, state: "pending" }],
    availability };
}
type FixtureRecipe = (typeof recipes)[number];
type SmartFixture = {
  recipes: (Omit<FixtureRecipe, "document"> & { document: Omit<FixtureRecipe["document"], "steps"> & { steps: Step[] } })[];
  orders: (typeof orderRow)[];
};
async function fixture(page: Page, theme: "light" | "dark" = "light", bake?: SmartFixture) {
  let writes = 0;
  let picked = false;
  const time = Date.now();
  await page.addInitScript(({ user, theme }) => {
    const exp = Math.floor(Date.now()/1000) + 3600;
    const token = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })) + "." + btoa(JSON.stringify({ sub: user.id, exp })) + ".fixture";
    if (!localStorage.getItem("bekah-auth")) localStorage.setItem("bekah-auth", JSON.stringify({ access_token: token,
      refresh_token: "fixture-refresh", token_type: "bearer", expires_at: exp, expires_in: 3600, user }));
    localStorage.setItem("bekah-theme",theme);
  },{ user, theme });
  const workspaceRecords: { id: string; kind: string; revision: number; document: unknown }[] = [{ id: session, kind: "session", revision: 1, document: {
    title: "Morning bake", date: today, status: "Active", mode: "Sequential", focusVersionId: version,
    recipes: [{ versionId: version, target: 2, completed: [] }],
    timers: [{ id: id(23), versionId: version, stepId: step, label: "Rolls proofing", start: time, deadline: time + 1_100_000, cancelled: false }],
    prepared: [], feedback: {}, shots: {}, oven: { phase: "Available", notes: "" },
  } },{ id: task, kind: "task", revision: 1, document: { title: "Check flour stock", date: today, status: "Open", section: "Preparation" } }];
  await page.route("http://127.0.0.1:3199/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const headers = { "Access-Control-Allow-Origin": "*" };
    if (path.endsWith("/planner_records") && request.method() === "POST") {
      const { id, kind, document } = request.postDataJSON();
      const row = { id, kind, document, revision: 0 };
      workspaceRecords.push(row);
      await route.fulfill({ json: row, headers });
      return;
    }
    if (path.endsWith("/planner_records") && request.method() === "PATCH") {
      const id = url.searchParams.get("id")?.slice(3);
      const row = workspaceRecords.find((entry) => entry.id === id);
      if (row) Object.assign(row, request.postDataJSON());
      await route.fulfill({ json: row ?? null, headers });
      return;
    }
    const data = path.endsWith("/workspaces") ? [{ id: workspace, name: "Test kitchen" }] :
      path.endsWith("/planner_records") ? workspaceRecords : path.endsWith("/recipe_versions") ? bake?.recipes ?? recipes :
      path.endsWith("/recipe_approvals") ? (bake?.recipes ?? recipes).map(({ id, recipe_id }) => ({ recipe_id, version_id: id })) : path.endsWith("/user") ? user : [];
    await route.fulfill({ json: data, headers });
  });
  await page.route("**/api/bakery/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const endpoint = url.pathname.split("/").at(-1);
    if (endpoint === "dashboard") {
      if (req.method() === "POST" && req.postDataJSON()?.action === "pickup") { writes++; picked = true; }
      const snapshot = dashboard(picked);
      if (bake) snapshot.data.orders = bake.orders;
      await route.fulfill({ json: snapshot });
    } else if (endpoint === "orders") {
      const row = { ...orderRow, picked_up_at: picked ? pickup : null };
      await route.fulfill({ json: url.searchParams.has("id") ? { order: { ...row, email: "order@example.test",
        payment_updated_at: today + "T13:00:00Z", audit: [{ action: "paid", at: today + "T13:00:00Z" }] } } :
        { orders: url.searchParams.get("view") === "new" ? [] : [row], more: false, manualEnabled: false } });
    } else if (endpoint === "costs") {
      if (req.method() === "POST") {
        const input = req.postDataJSON();
        if (input.confirm && input.preview_token === "fixture-preview") writes++;
        await route.fulfill({ json: input.confirm ?
          { status: "saved", message: "Purchase saved." } :
          { status: "preview", message: "Unsalted butter: 4 lb for $21.96. Save it?", preview_token: "fixture-preview" } });
        return;
      }
      const from = url.searchParams.get("from") ?? addDays(today,-6);
      const through = url.searchParams.get("through") ?? today;
      await route.fulfill({ json: { products, ingredients: [{ id: butter, name: "Unsalted butter" }],
        purchases: [{ id: id(25), item_id: butter, purchased_on: today, pack_quantity: 4, pack_unit: "lb",
          total_cents: 2196, base_quantity: 1814.36948, store: "Grocery store" }],
        ...compareMoneyPeriods(sold,from,through,products) } });
    } else if (endpoint === "finance") {
      await route.fulfill({ json: { square: { payments: 5, collected: 54000, tax: 0, tips: 0, discounts: 0, fees: 600, feeMissing: 0, taxMissing: 0 },
        refunds: { count: 0, refunded: 0 }, inventoryPurchases: { unpriced: 0, total: 2196 }, productSales: [], entries: [], manual: {} } });
    } else if (endpoint === "inventory") {
      await route.fulfill({ json: { items, conversions: [{ item_id: butter, name: "unsalted butter", unit: "g", base_per_unit: 1 }], legacy: [],
        shopping: [{ id: shopping, item_id: butter, label: "Unsalted butter", needed_on: today, store: "Grocery store", quantity: 453,
          state: "planned", pack_count: 1, estimate_cents: 549, revision: 0 }], demand: dashboard(picked).data } });
    } else if (endpoint?.includes("photo")) {
      await route.fulfill({ json: { enabled: true, canPublish: false, products: [{ id: "loaf", label: "Classic sandwich loaf" }], galleries: [], photos: [] } });
    } else {
      await route.fulfill({ json: { enabled: false, orders: [], items: [], requirements: [], uploads: [], records: [] } });
    }
  });
  return () => writes;
}
const pages = [
  ["Today", "/", /^Good (morning|afternoon|evening)/], ["Orders", "/orders", "Orders"], ["Bake", "/bake", "Bake"],
  ["Recipes", "/recipes", "Recipes"], ["Photos", "/photos", "Photos"], ["Planner", "/planner", "Planner"],
  ["Shopping", "/shopping", "Shopping"], ["Inventory", "/inventory", "Inventory"],
  ["Website", "/website", "Website"], ["Money", "/money", "Money"], ["Settings", "/settings", "Settings"],
] as const;

async function navigate(page: Page,label: string) {
  const nav = page.getByRole("navigation",{ name: "Main navigation" });
  const entry = nav.getByRole("button",{ name: label, exact: true });
  if (await entry.isVisible()) { await entry.click(); return; }
  await nav.getByRole("button",{ name: "More", exact: true }).click();
  await page.getByRole("main").getByRole("button",{ name: new RegExp(`^${label}( |$)`) }).first().click();
}
const noOverflow = (page: Page) => expect.poll(() => page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth && document.querySelector("main")!.scrollWidth <= document.querySelector("main")!.clientWidth)).toBe(true);

test("every page is reachable and mobile More and browser history work", async ({ page }) => {
  await fixture(page);
  await page.goto("/");
  await expect(page.getByRole("navigation",{ name: "Main navigation" })).toBeVisible();
  for (const [label,path,heading] of pages) {
    await navigate(page,label);
    await expect(page).toHaveURL(new RegExp(path === "/" ? "/$" : path + "$"));
    await expect(page.getByRole("heading",{ name: heading, level: 1 })).toBeVisible();
    await noOverflow(page);
  }
  if (page.viewportSize()!.width < 700) {
    await expect(page.getByRole("navigation").getByRole("button",{ name: "More", exact: true })).toHaveAttribute("aria-current","page");
    await page.getByRole("main").getByRole("button",{ name: "More", exact: true }).click();
    await expect(page).toHaveURL(/\/more$/);
    await page.goBack();
    await expect(page.getByRole("heading",{ name: "Money", level: 1 })).toBeVisible();
  }
  await expect(page.getByRole("button",{ name: /Resume baking/ })).toBeVisible();
});

test("Money uses the selected period and all three charts fit", async ({ page }) => {
  await fixture(page);
  await page.goto("/money");
  const figures = page.getByRole("region",{ name: "Operating results" });
  await expect(figures.getByRole("heading",{ name: "Cost per item" })).toBeVisible();
  for (const title of ["Sales and costs","Where each dollar went","Best sellers","Prices you logged"]) {
    await expect(figures.getByRole("heading",{ name: title })).toBeVisible();
  }
  const profit = page.locator(".nb-profit strong");
  await page.getByRole("button",{ name: "7 days", exact: true }).click();
  await expect(profit).not.toBeEmpty();
  await expect(figures.getByText("+20% vs previous period")).toBeVisible();
  await expect(profit).not.toContainText(".");
  const weekly = await profit.textContent();
  await page.getByRole("button",{ name: "30 days", exact: true }).click();
  await expect(profit).not.toHaveText(weekly!);
  await expect(figures.getByText(/vs previous period/)).toHaveCount(0);
  if (page.viewportSize()!.width < 700) {
    await expect(figures.getByText("Goods cost", { exact: true })).toBeVisible();
    const labels = await figures.locator(".nb-stat-tile p").evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).whiteSpace));
    expect(labels).toEqual(["nowrap", "nowrap", "nowrap"]);
  }
  const download = page.waitForEvent("download");
  await page.getByRole("button",{ name: "Download CSV" }).click();
  expect((await download).suggestedFilename()).toContain("bekah-orders");
  await noOverflow(page);
});

test("pickup undo prevents the write and completion commits after five seconds", async ({ page }) => {
  const writes = await fixture(page);
  await page.goto("/orders");
  const mark = page.getByRole("button",{ name: /Mark (picked up|done)/ });
  await mark.click();
  await expect(page.getByRole("button",{ name: "Undo", exact: true })).toBeVisible();
  await page.getByRole("button",{ name: "Undo", exact: true }).click();
  expect(writes()).toBe(0);
  await mark.click();
  await expect.poll(writes,{ timeout: 7500 }).toBe(1);
  await expect(page.getByText("Picked up",{ exact: true }).first()).toBeVisible();
  await page.getByRole("button",{ name: "View order for " + buyer }).click();
  await expect(page.getByRole("heading",{ name: buyer })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/orders$/);
  if (page.viewportSize()!.width >= 1280) await expect(page.getByRole("heading",{ name: buyer })).toBeVisible();
  else await expect(page.getByRole("heading",{ name: buyer })).toHaveCount(0);
});

test("Today uses live sales comparison and keeps pickup times and phone scroll clearance consistent", async ({ page }) => {
  await fixture(page);
  await page.goto("/");
  const weekly = page.getByRole("button", { name: "Sales this week, open Money" });
  await expect(weekly.getByText("20% vs last week")).toBeVisible();
  await expect(weekly.getByText("$108", { exact: true })).toBeVisible();
  const clock = page.locator(".nb-today .pickup-clock").first();
  await expect(clock.locator("time small")).toBeVisible();
  const phone = page.viewportSize()!.width < 700;
  expect(await clock.evaluate((node) => ({
    width: node.getBoundingClientRect().width,
    timeSize: getComputedStyle(node.querySelector("time")!).fontSize,
    timeWeight: getComputedStyle(node.querySelector("time")!).fontWeight,
    unitSize: getComputedStyle(node.querySelector("time small")!).fontSize,
    unitWeight: getComputedStyle(node.querySelector("time small")!).fontWeight,
    displayFont: getComputedStyle(node.querySelector("time")!).fontFamily.includes("Fraunces"),
  }))).toEqual({ width: phone ? 50 : 58, timeSize: phone ? "15px" : "16px", timeWeight: "400", unitSize: "11px", unitWeight: "700", displayFont: true });
  const unit = page.locator(".nb-today .today-bake-row .bake-amount small").first();
  expect(await unit.evaluate((node) => node.getBoundingClientRect().width)).toBe(50);
  if (phone) {
    const sizes = await page.evaluate(async () => {
      const main = document.querySelector<HTMLElement>(".nb-workspace")!;
      const content = document.querySelector<HTMLElement>(".nb-page-content")!;
      const controls = document.querySelector<HTMLElement>(".nb-phone-chrome .nb-resume")!;
      const tabs = document.querySelector<HTMLElement>(".nb-tabbar")!;
      main.scrollTo({ top: main.scrollHeight, behavior: "instant" });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return {
        padding: parseFloat(getComputedStyle(content).paddingBottom),
        requirement: tabs.offsetHeight + controls.offsetHeight + 16,
        clearance: controls.getBoundingClientRect().top - content.lastElementChild!.getBoundingClientRect().bottom,
      };
    });
    expect(sizes.padding).toBe(sizes.requirement);
    expect(sizes.clearance).toBeGreaterThanOrEqual(7);
    if (process.env.BEKAH_SCREENSHOT_DIR) {
      const evidence = join(process.env.BEKAH_SCREENSHOT_DIR, "Evidence");
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, "iphone-today-bottom.png"), animations: "disabled", scale: "css" });
    }
  } else if (page.viewportSize()!.width >= 1280) {
    await expect(page.getByRole("heading", { name: "Kitchen planner" })).toHaveCount(0);
    await page.getByRole("button", { name: /To do Check flour stock/ }).click();
    await expect(page.getByRole("heading", { name: "Kitchen planner" })).toBeVisible();
  }
});

test("Orders keeps a single filter, puts search in the wide header and selects a Mac order automatically", async ({ page }) => {
  await fixture(page, "dark");
  await page.goto("/orders");
  await expect(page.getByText("1 open order", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Orders", exact: true }).getByRole("button")).toHaveText(["Pickups", "New", "All"]);
  await expect(page.getByRole("group", { name: "Order layout" })).toHaveCount(0);
  const width = page.viewportSize()!.width;
  const search = page.getByRole("searchbox", { name: "Search orders" });
  if (width < 700) await expect(search).toBeHidden();
  else {
    await expect(search).toBeVisible();
    await expect(page.locator(".nb-brand .brand-dark")).toBeVisible();
    const logo = await page.request.get("/brand/hb-horizontal-reverse.svg");
    expect(await logo.text()).not.toContain("<rect");
    if (width < 1280) await expect(page.locator(".nb-order-header-search kbd")).toBeHidden();
  }
  const detail = page.getByRole("article", { name: "Order for " + buyer });
  if (width >= 1280) {
    await expect(detail).toBeVisible();
    await expect.poll(() => detail.evaluate((panel) => ({
      width: panel.getBoundingClientRect().width,
      gap: panel.getBoundingClientRect().left - document.querySelector(".nb-order-main")!.getBoundingClientRect().right,
    }))).toEqual({ width: 380, gap: 0 });
  } else await expect(detail).toHaveCount(0);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await expect(page.getByText("No orders match these filters.")).toBeVisible();
  await expect(page.getByText("1 open order", { exact: true })).toBeVisible();
});

test("Smart Baking starts from selected orders and switches recipes during proofing", async ({ page }) => {
  const booked = [
    { ...orderRow, buyer: "Bread pickup", kitchen_state: "confirmed" },
    { ...orderRow, id: id(210), buyer: "Roll pickup", kitchen_state: "confirmed", production: [],
      items: [{ ...orderRow.items[0], id: "roll", label: "Cinnamon rolls", quantity: 2,
        mapping: { ...mapping, parts: [{ versionId: recipes[1].id, units: 1 }] } }] },
    { ...orderRow, id: id(211), buyer: "Ready pickup", production: [] },
    { ...orderRow, id: id(212), buyer: "Unmapped pickup", kitchen_state: "confirmed", production: [],
      items: [{ ...orderRow.items[0], mapping: null! }] },
  ];
  const smartRecipes: SmartFixture["recipes"] = recipes.map((recipe, index) => index === 0 ? {
    ...recipe, document: { ...recipe.document, steps: [
      { ...recipe.document.steps[0], instruction: "Let the loaf proof.", kind: "Rest", minutes: 90 },
      { id: id(215), instruction: "Bake the loaf.", kind: "Oven", minutes: 30, temperature: 400, ingredients: [] },
    ] },
  } : recipe);
  await fixture(page, "light", { recipes: smartRecipes, orders: booked });
  await page.goto("/bake");
  await page.getByRole("button", { name: "Start Smart Baking", exact: true }).click();
  const bread = page.getByRole("checkbox", { name: /Bread pickup/ });
  const rolls = page.getByRole("checkbox", { name: /Roll pickup/ });
  await expect(bread).toBeChecked();
  await expect(rolls).toBeChecked();
  await expect(bread.locator("..").locator("span")).toHaveCSS("text-decoration-line", "none");
  await expect(page.getByRole("checkbox", { name: /Ready pickup/ })).toHaveCount(0);
  await expect(page.getByText("Only mapped quantities will be included.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Bake date")).toHaveValue(today);
  await expect(page.getByText("Recommended start", { exact: true })).toBeVisible();
  await rolls.uncheck();
  await expect(rolls).not.toBeChecked();
  await rolls.check();
  await page.getByRole("button", { name: "Begin Smart Baking" }).click();
  await expect(page.getByRole("heading", { name: "Let the loaf proof." })).toBeVisible();
  await page.getByRole("button", { name: "Start 90 min timer" }).click();
  await expect(page.getByRole("heading", { name: "Weigh the butter and let it soften before mixing." })).toBeVisible();
  await expect(page.getByRole("region", { name: "Smart Baking plan" })).toContainText("Cinnamon rolls");
  await expect(page.locator(".bake-timer-toggle")).toContainText("active timer");
  await page.getByRole("button", { name: "Complete step" }).click();
  await expect(page.getByRole("heading", { name: "Let the loaf proof." })).toBeVisible();
  // Simulate checking the dough and confirming that proofing is complete.
  await page.getByRole("button", { name: "Complete step" }).click();
  await page.getByRole("button", { name: "Preheat to 400 °F" }).click();
  await expect(page.getByRole("button", { name: "Start 30 min timer" })).toBeDisabled();
  await page.getByRole("button", { name: "Oven ready" }).click();
  await expect(page.getByRole("button", { name: "Start 30 min timer" })).toBeEnabled();
});

test("purchase UI previews before asking for confirmation", async ({ page }) => {
  const writes = await fixture(page);
  await page.goto("/shopping");
  await page.getByRole("button",{ name: "Record purchase" }).click();
  const dialog = page.getByRole("dialog",{ name: "Record purchase" });
  await dialog.getByLabel("Ingredient or packaging").fill("Unsalted butter");
  await dialog.getByLabel("Quantity",{ exact: true }).fill("4");
  await dialog.getByLabel("Unit",{ exact: true }).fill("lb");
  await dialog.getByLabel("Total paid ($)").fill("21.96");
  await dialog.getByRole("button",{ name: "Preview purchase" }).click();
  await expect(dialog.getByText(/Save it\?/)).toBeVisible();
  expect(writes()).toBe(0);
  await dialog.getByRole("button",{ name: "Confirm purchase" }).click();
  await expect(page.getByText("Purchase saved.")).toBeVisible();
  expect(writes()).toBe(1);
});

for (const theme of ["light","dark"] as const) test(`captures every notebook page in ${theme}`,async ({ page },info) => {
  const directory = process.env.BEKAH_SCREENSHOT_DIR;
  test.skip(!directory,"Screenshot export is optional in CI.");
  test.setTimeout(100000);
  await mkdir(directory!,{ recursive: true });
  await fixture(page,theme);
  await page.emulateMedia({ reducedMotion:"reduce" });
  const ready = {
    Today: () => page.getByRole("button",{ name: "Sales this week, open Money" }),
    Orders: () => page.getByRole("button",{ name: "View order for " + buyer }),
    Bake: () => page.getByRole("heading",{ name: "In the kitchen", exact: true }),
    Recipes: () => page.getByRole("button",{ name: "Classic sandwich loaf", exact: true }),
    Photos: () => page.getByRole("button",{ name: "Take photo", exact: true }),
    Planner: () => page.locator(".nb-week"),
    Shopping: () => page.getByRole("heading",{ name: "Grocery needs" }),
    Inventory: () => page.getByRole("button",{ name: "Count stock" }),
    Website: () => page.getByRole("heading",{ name: "Ordering is open" }),
    Money: () => page.getByRole("heading",{ name: "Where each dollar went" }),
  };
  const screens = [...pages, ["Order detail","/orders?order="+order,buyer], ["Kitchen Dark","/bake/"+session,"Baking session"]] as const;
  for (const [label,path,heading] of screens) {
    await page.goto(path);
    await expect(page.getByRole("heading",{ name: heading, exact: typeof heading === "string" })).toBeVisible();
    if (label in ready) await expect(ready[label as keyof typeof ready]()).toBeVisible();
    if (label === "Orders" && page.viewportSize()!.width >= 1280) {
      await expect(page.getByRole("heading", { name: buyer, exact: true })).toBeVisible();
    }
    await noOverflow(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
    await page.screenshot({ path: join(directory!,`${info.project.name}-${theme}-${label.toLowerCase().replaceAll(" ","-")}.png`), animations: "disabled", scale: "css" });
  }
  if (page.viewportSize()!.width < 700) {
    await page.goto("/more");
    await expect(page.getByRole("heading",{ name: "More", exact: true })).toBeVisible();
    await page.screenshot({ path: join(directory!,`${info.project.name}-${theme}-more.png`), animations: "disabled", scale: "css" });
  }
});
