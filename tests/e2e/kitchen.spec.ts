import { test, expect, type Page } from "@playwright/test";
import { easternDate, addDays } from "../../lib/domain";

async function navigate(page: Page, label: string) {
  const sessionExit = page.getByRole("button", { name: "Leave baking session", exact: true });
  const nav = page.getByRole("navigation", { name: "Main navigation" }).filter({ visible: true });
  await expect(sessionExit.or(nav).first()).toBeVisible();
  if (await sessionExit.isVisible()) await sessionExit.click();
  await expect(nav).toBeVisible();
  const item = nav.getByRole("button", { name: label, exact: true });
  if ((page.viewportSize()?.width ?? 800) >= 700 || await item.isVisible()) { await item.click(); return; }
  await nav.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("main").getByRole("button", { name: new RegExp(`^${label}( |$)`) }).first().click();
}

const startForm = (page: Page) => page.getByRole("button", { name: "Start baking", exact: true })
  .and(page.locator("button:not(.persistent-bake)"));

async function createRecipe(page: Page, name: string, status = "Ready for Testing") {
  await navigate(page, "Recipes");
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Recipe name").fill(name);
  await page.getByLabel("Original yield", { exact: true }).fill("24");
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption(status);
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient name").fill("Unsalted butter");
  await page.getByLabel("Quantity", { exact: true }).fill("240");
  await page.getByLabel("Unit", { exact: true }).fill("g");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Instruction", { exact: true }).fill("Mix the butter until smooth.");
  await page.getByLabel("Minutes", { exact: true }).fill("5");
  await page.getByText("Ingredients for this step").click();
  await page.getByRole("checkbox", { name: "Unsalted butter" }).check();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

test("plans and reschedules batches, then resumes state and timers after an offline reload", async ({ page, context }) => {
  const today = easternDate();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /^Good (morning|afternoon|evening)/ })).toBeVisible();
  const recipeNames = ["Test lemon cookies", "Test chocolate cookies", "Test vanilla cookies"];
  for (const name of recipeNames) await createRecipe(page, name);
  await navigate(page, "Today");
  await page.getByRole("button", { name: "Add event", exact: true }).click();
  await page.getByLabel("Event title").fill("Friday cookie test");
  for (const name of recipeNames) {
    await page.getByRole("checkbox", { name, exact: true }).check();
    await page.getByLabel(`Target for ${name}`).fill("5");
  }
  await page.getByRole("button", { name: "Save event" }).click();
  await navigate(page, "Today");
  await expect(page.getByRole("heading", { name: "Friday cookie test", exact: true })).toBeVisible();
  await page.getByRole("heading", { name: "Friday cookie test", exact: true }).locator("..").getByRole("button", { name: "Edit event" }).click();
  await page.getByLabel("Event date").fill(addDays(today, 1));
  await page.getByRole("button", { name: "Save event" }).click();
  await expect(page.getByRole("heading", { name: "Friday cookie test" })).toHaveCount(1);
  await page.getByRole("heading", { name: "Friday cookie test", exact: true }).locator("..").getByRole("button", { name: "Start baking" }).click();
  await page.getByRole("radio", { name: /^Smart Baking/ }).check();
  await page.getByRole("button", { name: "Begin session" }).click();
  await expect(page.getByText("50 g", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Complete step" }).click();
  await page.getByRole("button", { name: "Set timer" }).click();
  await page.getByRole("button", { name: "Start timer" }).click();
  await expect(page.locator(".bake-timer-toggle")).toContainText("active timer");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(".bake-session-summary")).toHaveText("Friday cookie test");
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Baking session sections" }).getByRole("button", { name: "Overview" }).click();
  await expect(page.locator(".bake-overview-row").filter({ hasText: "Test lemon cookies" })).toContainText("1 of 1 steps");
  await expect(page.locator(".bake-timer-toggle")).toBeVisible();
  await context.setOffline(false);
  await navigate(page, "Photos");
  await expect(page.getByRole("heading", { name: "Test lemon cookies", exact: true })).toBeVisible();
  await expect(page.locator(".photos-workspace")).toHaveCount(1);
  await expect(page.locator(".photos-shot-option")).toHaveCount(6);
  await page.getByRole("combobox", { name: "Hero shot status", exact: true }).selectOption("Captured");
  await page.getByText("Baking feedback", { exact: true }).click();
  await page.getByLabel("Actual yield").fill("5");
  await page.getByRole("button", { name: "Save feedback" }).click();
  await expect(page.getByText("Feedback saved", { exact: true })).toBeVisible();
});

test("uses real brand assets, persists theme and keeps the viewport free of horizontal scrolling", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /^Good (morning|afternoon|evening)/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect((await manifest.json()).display).toBe("standalone");
  expect((await page.request.get("/icon-180.png")).ok()).toBe(true);
  await navigate(page, "Settings");
  await page.getByRole("combobox", { name: "Kitchen theme", exact: true }).selectOption("dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("keeps an approved recipe while a new draft is being developed", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Test espresso cookies", "Tested");
  await page.getByRole("button", { name: "Make preferred version" }).click();
  await page.getByRole("button", { name: "Make preferred", exact: true }).click();
  await expect(page.getByText("Preferred", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Tested", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "New revision" }).click();
  await page.getByLabel("Recipe name").fill("Test espresso cookies revision");
  await page.getByLabel("Reason for revision").fill("Try real brewed espresso.");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("heading", { name: "Test espresso cookies revision", exact: true })).toBeVisible();
  await expect(page.getByText("Try real brewed espresso.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "All recipes" }).click();
  await expect(page.getByRole("heading", { name: "Test espresso cookies", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Test espresso cookies revision", exact: true })).toHaveCount(0);
});

test("duplicates and scales an independent recipe, then archives the copy", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Original cookie recipe", "Tested");
  const original = page.url();
  await page.getByRole("button", { name: "Make preferred version" }).click();
  await page.getByRole("button", { name: "Make preferred", exact: true }).click();
  await page.getByRole("button", { name: "Duplicate recipe" }).click();
  await page.reload();
  await expect(page.getByLabel("Recipe name")).toHaveValue("Original cookie recipe (copy)");
  await expect(page.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("Draft");
  await page.getByLabel("Recipe component").fill("Dough");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("heading", { name: "Original cookie recipe (copy)", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Dough", exact: true })).toBeVisible();
  await page.getByLabel("Target pieces").fill("12");
  await expect(page.getByText("120 g · Unsalted butter", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New revision" }).click();
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("Archived");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await page.getByRole("button", { name: "All recipes" }).click();
  await expect(page.getByRole("heading", { name: "Original cookie recipe", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Original cookie recipe (copy)", exact: true })).toHaveCount(0);
  await page.goto(original);
  await expect(page.getByText("Preferred", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("240 g · Unsalted butter", { exact: true })).toBeVisible();
});

test("carries separate batter and frosting quantities into guided cake baking", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Lemon cake scaling fixture", "Tested");
  await page.getByRole("button", { name: "New revision" }).click();
  await page.getByLabel("Category", { exact: true }).fill("Cakes");
  await page.getByLabel("Original yield", { exact: true }).fill("3");
  await page.getByLabel("Yield unit", { exact: true }).fill("layers");
  await page.getByLabel("Original round pan diameter (in)", { exact: true }).fill("8");
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("Tested");
  await page.getByLabel("Quantity", { exact: true }).fill("360");
  await page.getByLabel("Recipe component", { exact: true }).fill("Cake layers");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient name", { exact: true }).last().fill("Powdered sugar");
  await page.getByLabel("Quantity", { exact: true }).last().fill("240");
  await page.getByLabel("Unit", { exact: true }).last().fill("g");
  await page.getByLabel("Recipe component", { exact: true }).last().fill("Lemon frosting");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Instruction", { exact: true }).last().fill("Beat the frosting.");
  await page.getByText("Ingredients for this step").last().click();
  await page.getByRole("checkbox", { name: "Powdered sugar", exact: true }).last().check();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await page.getByText("Scale round cake", { exact: true }).click();
  await page.getByLabel("Scale cake by").selectOption("servings");
  await page.getByLabel("Original servings").fill("12");
  await page.getByLabel("Desired servings").fill("24");
  await expect(page.getByText("Use 2 times the original batter batch.")).toBeVisible();
  await page.getByLabel("Scale cake by").selectOption("pans");
  await page.getByLabel("Target pan diameter (in)").fill("10");
  await page.getByLabel("Target layers").fill("2");
  await page.getByLabel("Frosting batches").fill("0.5");
  await page.getByLabel("Weight of mixed batter (g)").fill("375");
  await page.getByLabel("Safe batter weight per pan (g)").fill("180");
  await expect(page.getByRole("alert").filter({ hasText: "exceeds the safe fill" })).toBeVisible();
  await expect(startForm(page)).toBeDisabled();
  await page.getByLabel("Safe batter weight per pan (g)").fill("200");
  await expect(page.getByText("Divide evenly into 2 pans, 187.5 g per pan.")).toBeVisible();
  await expect(page.getByText("375 g · Unsalted butter", { exact: true })).toBeVisible();
  await expect(page.getByText("120 g · Powdered sugar", { exact: true })).toBeVisible();
  await startForm(page).click();
  await page.reload();
  await page.getByRole("button", { name: "Begin session" }).click();
  await expect(page.getByText("Planned pans · 2 × 10-inch pans", { exact: true })).toBeVisible();
  await expect(page.getByText("375 g", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Complete step" }).click();
  await expect(page.getByText("120 g", { exact: true })).toBeVisible();
});

test("scales a tested master dough into a flavor recipe and its guided prep", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Master cookie dough fixture", "Tested");
  await page.getByRole("button", { name: "New revision" }).click();
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("Tested");
  await page.getByText("Measured dough yield", { exact: true }).click();
  await page.getByLabel("Measured full batch weight for shared recipes (g)").fill("1006");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await page.getByRole("button", { name: "Make preferred version" }).click();
  await page.getByRole("button", { name: "Make preferred", exact: true }).click();
  await createRecipe(page, "Mini chocolate chip fixture", "Tested");
  await page.getByRole("button", { name: "New revision" }).click();
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("Tested");
  await page.getByLabel("Ingredient name").fill("Master dough");
  await page.getByLabel("Quantity", { exact: true }).fill("251.5");
  await page.getByLabel("Use a linked recipe").selectOption({ label: "Master cookie dough fixture" });
  await page.getByRole("textbox", { name: "Instruction", exact: true }).fill("Fold chocolate chips into the master dough.");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("button", { name: "View Master cookie dough fixture" })).toBeVisible();
  await startForm(page).click();
  await page.getByRole("button", { name: "Begin session" }).click();
  await page.getByRole("navigation", { name: "Baking session sections" }).getByRole("button", { name: "Prep" }).click();
  await expect(page.getByRole("heading", { name: "Shared recipe batches" })).toBeVisible();
  await expect(page.getByText("60 g", { exact: true })).toBeVisible();
  await page.getByText("Master cookie dough fixture · 0.25 batches", { exact: true }).click();
  await expect(page.getByText("60 g Unsalted butter", { exact: true })).toBeVisible();
  await expect(page.getByText("5 min", { exact: true })).toBeVisible();
});

test("reviews recipe text extracted from Word, PDF and a screenshot", async ({ page }) => {
  test.setTimeout(90000);
  await page.goto("/");
  await navigate(page, "Recipes");
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByText("Import source text").click();
  const input = page.getByLabel("Upload a document or screenshot");
  const paste = page.getByLabel("Paste recipe or transcript");
  await input.setInputFiles("tests/fixtures/test-recipe.docx");
  await expect(paste).toHaveValue(/240 g unsalted butter/i);
  await page.getByRole("button", { name: "Review pasted source" }).click();
  await expect(page.getByLabel("Recipe name")).toHaveValue("Test shortbread");
  await expect(page.getByLabel("Quantity", { exact: true })).toHaveValue("240");
  await input.setInputFiles("tests/fixtures/test-recipe.pdf");
  await expect(paste).toHaveValue(/240 g unsalted butter/i);
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 260;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    ctx.font = "48px Arial";
    ctx.fillText("240 g unsalted butter", 40, 100);
    ctx.fillText("Mix the butter until smooth.", 40, 180);
    return canvas.toDataURL().split(",")[1];
  });
  await paste.clear();
  await input.setInputFiles({ name: "recipe.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await expect(paste).toHaveValue(/240 g unsalted butter/i, { timeout: 55000 });
});

test("makes an untested, finalized recipe preferred without calling it tested", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Test finalized rolls", "Ready for Testing");
  await page.getByRole("button", { name: "Make preferred version" }).click();
  await expect(page.getByText("This version has not been tested yet.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Make preferred", exact: true }).click();
  await expect(page.getByText("Preferred", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Ready for Testing", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Tested", { exact: true })).toHaveCount(0);
  await startForm(page).first().click();
  await expect(page.getByText("Test finalized rolls").first()).toBeVisible();
});

test("adds recipe photos, sets and changes the main photo, and removes one without touching the recipe", async ({ page }) => {
  const sharp = (await import("sharp")).default;
  const jpeg = (r: number, g: number, b: number) => sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();
  await page.goto("/");
  await createRecipe(page, "Test photo cookies");
  const ingredients = await page.getByRole("heading", { name: "Ingredients" }).locator("..").innerText();
  await page.getByRole("button", { name: "Add Photos" }).click();
  await page.locator('input[type="file"]').setInputFiles([
    { name: "first.jpg", mimeType: "image/jpeg", buffer: await jpeg(200, 140, 60) },
    { name: "second.jpg", mimeType: "image/jpeg", buffer: await jpeg(90, 60, 30) },
  ]);
  await expect(page.getByAltText("Preview of second.jpg")).toBeVisible();
  // The first photo is the default main photo when the recipe has none.
  await expect(page.getByRole("radio", { name: "Main photo" }).first()).toBeChecked();
  await page.getByRole("button", { name: "Edit photo" }).first().click();
  await page.getByRole("button", { name: "Rotate" }).click();
  await page.getByLabel("Zoom").fill("1.5");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Save 2 photos" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Photos saved." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Select photo 1, main photo" })).toBeVisible();
  await expect(page.locator(".recipe-hero img")).toBeVisible();
  const hero = await page.locator(".recipe-hero img").evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);
  expect(hero).toEqual([1920, 1080]);
  // The main photo replaces the placeholder on the recipe card.
  await page.getByRole("button", { name: "All recipes" }).click();
  const card = page.locator(".recipe-card").filter({ hasText: "Test photo cookies" });
  await expect(card.locator(".recipe-thumb.has-photo img")).toBeVisible();
  await card.getByRole("button", { name: "Test photo cookies" }).click();
  // Change the main photo, reorder, caption, then remove one after confirming.
  await page.getByRole("button", { name: "Select photo 2" }).click();
  await page.getByRole("button", { name: "Set as Main" }).click();
  await expect(page.getByRole("button", { name: "Select photo 2, main photo" })).toBeVisible();
  await page.getByLabel("Caption", { exact: true }).fill("Golden edges");
  await page.getByRole("button", { name: "Save caption" }).click();
  await expect(page.getByText("Golden edges", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Move earlier" }).click();
  await expect(page.getByRole("button", { name: "Select photo 1, main photo" })).toBeVisible();
  await page.getByRole("button", { name: "Select photo 2" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(page.locator(".photo-gallery li")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Select photo 1, main photo" })).toBeVisible();
  // Photos never create a recipe revision or change the formula.
  expect(await page.getByRole("heading", { name: "Ingredients" }).locator("..").innerText()).toBe(ingredients);
  await expect(page.getByRole("heading", { name: "Version history" }).locator("..").locator(".row")).toHaveCount(1);
  // The main photo also shows when choosing recipes to bake.
  await startForm(page).first().click();
  await expect(page.locator(".pick .recipe-thumb.has-photo img").first()).toBeVisible();
});

test("explains unsupported photo files instead of saving them", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Test unsupported photo");
  await page.getByRole("button", { name: "Add Photos" }).click();
  await page.locator('input[type="file"]').setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a photo") }]);
  await expect(page.locator(".photo-dialog .notice.error")).toContainText("notes.txt is not a JPEG, PNG, WebP or HEIC photo.");
  await expect(page.getByRole("button", { name: /Save .*photo/ })).toBeDisabled();
});

test("deep-links to recipe and baking session screens and preserves browser history", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Deep link oatmeal cookies");
  await expect(page).toHaveURL(/\/recipes\/[a-f0-9-]+$/);
  const recipeUrl = page.url();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Deep link oatmeal cookies", exact: true })).toBeVisible();
  await startForm(page).click();
  await expect(page).toHaveURL(/\/bake\/new\?/);
  await page.getByRole("button", { name: "Begin session" }).click();
  await expect(page).toHaveURL(/\/bake\/[a-f0-9-]+$/);
  const sessionUrl = page.url();
  await page.reload();
  await expect(page.getByRole("button", { name: "Leave baking session" })).toBeVisible();
  await page.getByRole("button", { name: "Leave baking session" }).click();
  await expect(page).toHaveURL(/\/bake$/);
  await page.goBack();
  await expect(page).toHaveURL(sessionUrl);
  await page.goto(recipeUrl);
  await expect(page.getByRole("heading", { name: "Deep link oatmeal cookies", exact: true })).toBeVisible();
});

test("keeps active baking steps focused with accessible preparation and overview", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Baking workflow test");
  await startForm(page).click();
  await page.getByRole("button", { name: "Begin session" }).click();
  await expect(page.locator(".bake-current-step")).toBeVisible();
  await expect(page.locator(".bake-current-step")).toContainText("Mix the butter until smooth.");
  await expect(page.getByRole("heading", { name: "Baking session", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Complete step" })).toBeVisible();
  await expect(page.locator(".bake-step-actions")).toHaveCSS("position", "sticky");
  await expect(page.getByRole("button", { name: "Set timer" })).toBeVisible();
  const sections = page.getByRole("navigation", { name: "Baking session sections" });
  await sections.getByRole("button", { name: "Prep" }).click();
  await expect(page.getByRole("heading", { name: "Gather ingredients" })).toBeVisible();
  await sections.getByRole("button", { name: "Overview" }).click();
  await expect(page.locator(".bake-overview-row")).toContainText("0 of 1 steps");
  await sections.getByRole("button", { name: "Steps" }).click();
  await page.getByRole("button", { name: "Complete step" }).click();
  await sections.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Complete baking session" }).click();
  await page.getByRole("button", { name: "Yes, finish session" }).click();
  await expect(page.getByText("Baking session completed.")).toBeVisible();
});


test("photo workspace shows one batch at a time and avoids oversized panels", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Product photo navigation test");
  await startForm(page).click();
  await page.getByRole("button", { name: "Begin session" }).click();
  await page.getByRole("button", { name: "Complete step" }).click();
  await navigate(page, "Photos");
  await expect(page.getByRole("heading", { name: "Photos", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Product photo navigation test", exact: true })).toBeVisible();
  await expect(page.locator(".photos-workspace")).toHaveCount(1);
  await expect(page.locator(".photos-shot-option")).toHaveCount(6);
  await expect(page.locator(".photos-upload-fields")).toBeVisible();
  await expect(page.getByText("Connect Supabase Storage to upload photos.")).toBeVisible();
  await page.getByRole("button", { name: /Broken-open texture/ }).click();
  await expect(page.getByRole("combobox", { name: "Broken-open texture status" })).toHaveValue("Not started");
  await page.getByRole("combobox", { name: "Broken-open texture status" }).selectOption("Captured");
  await expect(page.locator(".photos-shot-option").filter({ hasText: "Broken-open texture" })).toHaveAttribute("data-status", "Captured");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});


test("Today keeps a scheduled bake compact and resumes an existing session instead of starting another", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Home dashboard biscuits");
  await navigate(page, "Today");
  await page.getByRole("button", { name: "Add event", exact: true }).click();
  await page.getByLabel("Event title").fill("Saturday biscuits");
  await page.getByRole("checkbox", { name: "Home dashboard biscuits", exact: true }).check();
  await page.getByRole("button", { name: "Save event" }).click();
  await navigate(page, "Today");
  const scheduled = page.locator(".today-event-card").filter({ hasText: "Saturday biscuits" });
  await expect(scheduled).toBeVisible();
  await expect(page.locator(".next-action")).toHaveCount(0);
  await expect(scheduled.getByRole("heading", { name: "Saturday biscuits", exact: true })).toBeVisible();
  await expect(scheduled.locator("details.today-event-recipes")).not.toHaveAttribute("open");
  await scheduled.getByRole("button", { name: "Start baking" }).click();
  await page.getByRole("button", { name: "Begin session" }).click();
  await navigate(page, "Today");
  await expect(page.locator(".today-live-card")).toHaveCount(1);
  await expect(page.locator(".today-live-card")).toContainText("Saturday biscuits");
  await expect(page.locator(".today-progress-track")).toHaveAttribute("role", "progressbar");
  await expect(scheduled.getByRole("button", { name: "Start baking" })).toHaveCount(0);
  await expect(scheduled.getByRole("button", { name: "Resume session" })).toBeVisible();
  await page.locator(".today-live-card").getByRole("button", { name: "Resume baking" }).click();
  await expect(page.getByRole("heading", { name: "Baking session", exact: true })).toBeVisible();
});

test("Today shows real tasks, moves checked items to completed, and allows editing", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /^Good (morning|afternoon|evening)/ })).toBeVisible();
  await page.locator(".today-page-actions").getByRole("button", { name: "Add task" }).click();
  await page.getByLabel("Task title").fill("Prepare vanilla for cookie dough");
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(page.locator(".today-task-group")).toContainText("Prepare vanilla for cookie dough");
  // Completing a task moves it into the collapsed completed section, so its
  // original checkbox intentionally unmounts before Playwright's check() assertion.
  await page.getByRole("checkbox", { name: "Prepare vanilla for cookie dough" }).click();
  await expect(page.getByText("Completed tasks · 1")).toBeVisible();
  await page.getByText("Completed tasks · 1").click();
  await expect(page.getByRole("checkbox", { name: "Prepare vanilla for cookie dough" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Prepare vanilla for cookie dough" }).click();
  await expect(page.locator(".today-task-group")).toContainText("Prepare vanilla for cookie dough");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});


test("Recipes library searches ingredients and uses compact grid and list layouts", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Cinnamon espresso cookies");
  await navigate(page, "Recipes");
  const results = page.locator(".recipe-library-results");
  await expect(results.locator(".recipe-card").filter({ hasText: "Cinnamon espresso cookies" })).toHaveCount(1);
  await page.getByRole("searchbox", { name: "Search recipes" }).fill("Unsalted butter");
  await expect(results.locator(".recipe-card").filter({ hasText: "Cinnamon espresso cookies" })).toHaveCount(1);
  await page.getByRole("searchbox", { name: "Search recipes" }).fill("Cinnamon espresso cookies");
  await expect(results.locator(".recipe-card")).toHaveCount(1);
  await page.getByRole("button", { name: "List view" }).click();
  await expect(results).toHaveClass(/is-list/);
  await page.getByRole("button", { name: "Grid view" }).click();
  await expect(results).not.toHaveClass(/is-list/);
  await page.getByRole("searchbox", { name: "Search recipes" }).fill("no match");
  await expect(page.getByRole("heading", { name: "No matching recipes" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(results.locator(".recipe-card").filter({ hasText: "Cinnamon espresso cookies" })).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("recipe detail shows the exact version used in a recorded baking session", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Jumbo cookie batch record");
  await startForm(page).click();
  await page.getByRole("button", { name: "Begin session" }).click();
  await page.getByRole("button", { name: "Complete step" }).click();
  await navigate(page, "Recipes");
  await expect(page.locator(".recipe-card").filter({ hasText: "Jumbo cookie batch record" })).toContainText("Used in a bake on");
  await page.getByRole("button", { name: "Jumbo cookie batch record" }).click();
  await expect(page.getByRole("region", { name: "Recent baking activity" })).toContainText("This exact recipe version was used.");
});

test("draft recipe status does not falsely claim that the formula was tested", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Working cookie formula", "Draft");
  await expect(page.getByText("This is a working draft, not a published baking formula.")).toBeVisible();
  await expect(startForm(page)).toBeDisabled();
});


test("Side-by-Side shows two equal step cards with independent progress, undo and timers", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Parallel butter cookies");
  await createRecipe(page, "Parallel cinnamon cookies");
  await navigate(page, "Today");
  await page.getByRole("button", { name: "Add event", exact: true }).click();
  await page.getByLabel("Event title").fill("Parallel baking session");
  for (const name of ["Parallel butter cookies", "Parallel cinnamon cookies"]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
  }
  await page.getByRole("button", { name: "Save event" }).click();
  await navigate(page, "Today");
  const event = page.locator(".today-event-card").filter({ hasText: "Parallel baking session" });
  await event.getByRole("button", { name: "Start baking" }).click();
  await page.getByRole("radio", { name: /^Side-by-Side/ }).check();
  await page.getByRole("button", { name: "Begin session" }).click();

  const panels = page.locator(".bake-side-panel");
  await expect(panels).toHaveCount(2);
  const first = panels.filter({ hasText: "Parallel butter cookies" });
  const second = panels.filter({ hasText: "Parallel cinnamon cookies" });
  await expect(first.locator(".bake-current-step")).toContainText("Mix the butter until smooth.");
  await expect(second.locator(".bake-current-step")).toContainText("Mix the butter until smooth.");

  const sizes = await panels.locator(".bake-current-step").evaluateAll((nodes) =>
    nodes.map((node) => ({ height: node.getBoundingClientRect().height, width: node.getBoundingClientRect().width,
      left: node.getBoundingClientRect().left })));
  expect(Math.abs(sizes[0].height - sizes[1].height)).toBeLessThan(2);
  expect(Math.abs(sizes[0].width - sizes[1].width)).toBeLessThan(2);
  expect(sizes[1].left).toBeGreaterThan(sizes[0].left);

  await first.getByRole("button", { name: "Complete step" }).click();
  await expect(first.getByRole("heading", { name: "Recipe complete" })).toBeVisible();
  await expect(second.locator(".bake-current-step")).toContainText("Mix the butter until smooth.");
  await first.getByRole("button", { name: "Undo" }).click();
  await expect(first.locator(".bake-current-step")).toContainText("Mix the butter until smooth.");

  await second.getByRole("button", { name: "Set timer" }).click();
  await second.getByRole("button", { name: "Start timer" }).click();
  await expect(page.locator(".bake-timer-toggle")).toContainText("active timer");

  const selector = page.getByRole("combobox", { name: "Baking mode" });
  await selector.selectOption("Sequential");
  await expect(page.locator(".bake-side-panel")).toHaveCount(0);
  await expect(page.locator(".bake-current-step")).toHaveCount(1);
  await selector.selectOption("Side-by-Side");
  await expect(page.locator(".bake-side-panel")).toHaveCount(2);

  await page.reload();
  await expect(page.getByRole("combobox", { name: "Baking mode" })).toHaveValue("Side-by-Side");
  await expect(page.locator(".bake-side-panel")).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("single recipe step cards keep the same height after advancing", async ({ page }) => {
  await page.goto("/");
  await createRecipe(page, "Stable step sizing cookies");
  // Add a second, longer step to exercise size consistency on the same recipe.
  await page.getByRole("button", { name: "New revision" }).click();
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Instruction", { exact: true }).last().fill(
    "Mix the ingredient thoroughly until light and fluffy, checking the texture and scraping down the bowl. " +
    "Repeat the mixing action carefully before setting the dough aside.");
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("Ready for Testing");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await startForm(page).first().click();
  await page.getByRole("button", { name: "Begin session" }).click();
  const step = page.locator(".bake-current-step");
  const firstHeight = await step.evaluate((node) => node.getBoundingClientRect().height);
  await page.getByRole("button", { name: "Complete step" }).click();
  await expect(step).toContainText("Mix the ingredient thoroughly");
  const secondHeight = await step.evaluate((node) => node.getBoundingClientRect().height);
  expect(Math.abs(firstHeight - secondHeight)).toBeLessThan(2);
});


test("clears selected test baking sessions, preserves recipes, and allows restoration", async ({ page }) => {
  await page.goto("/");
  for (const name of ["Practice bake cookies", "Practice bake cinnamon rolls"]) {
    await createRecipe(page, name);
    await startForm(page).first().click();
    await page.getByText("Session details").click();
    await page.getByLabel("Session name").fill("Test session for " + name);
    await page.getByRole("button", { name: "Begin session" }).click();
    if (name === "Practice bake cookies") {
      await page.getByRole("button", { name: "Complete step" }).click();
    }
  }
  await navigate(page, "Bake");
  await expect(page.locator(".bake-session-list").getByRole("button", { name: /^Test session for Practice bake/ })).toHaveCount(2);
  await page.getByRole("button", { name: "Manage sessions" }).click();
  await page.getByRole("checkbox", { name: "Select Test session for Practice bake cookies" }).check();
  await page.getByRole("checkbox", { name: "Select Test session for Practice bake cinnamon rolls" }).check();
  await page.getByRole("button", { name: "Clear selected (2)" }).click();
  const confirmation = page.getByRole("group", { name: "Confirm clearing sessions" });
  await expect(confirmation).toContainText("Test session for Practice bake cookies");
  await expect(confirmation).toContainText("Test session for Practice bake cinnamon rolls");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".bake-manage-row")).toHaveCount(2);
  await page.getByRole("button", { name: "Clear selected (2)" }).click();
  await confirmation.getByRole("button", { name: "Yes, clear 2" }).click();
  await expect(page.getByText("Ready for your next bake?")).toBeVisible();
  await expect(page.getByText("Cleared sessions (2)")).toBeVisible();

  await navigate(page, "Photos");
  await expect(page.getByText("No finished batches to photograph.", { exact: true })).toBeVisible();
  await navigate(page, "Recipes");
  await expect(page.locator(".recipe-card").filter({ hasText: "Practice bake cookies" })).toBeVisible();
  await expect(page.locator(".recipe-card").filter({ hasText: "Practice bake cinnamon rolls" })).toBeVisible();

  await navigate(page, "Bake");
  await page.getByText("Cleared sessions (2)").click();
  const cleared = page.locator(".bake-cleared-row").filter({ hasText: "Test session for Practice bake cookies" });
  await cleared.getByRole("button", { name: "Restore" }).click();
  await expect(page.locator(".bake-session-list").filter({ hasText: "Test session for Practice bake cookies" })).toBeVisible();
  await expect(page.getByText("Cleared sessions (1)")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Cleared sessions (1)")).toBeVisible();
  await navigate(page, "Photos");
  await expect(page.getByRole("heading", { name: "Practice bake cookies" })).toBeVisible();
});
