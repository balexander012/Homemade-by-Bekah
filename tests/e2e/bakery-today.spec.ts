import { expect, test } from "@playwright/test";

test("Today shows paid pickup details and completes a practice pickup without leaving the kitchen", async ({ page }) => {
  await page.goto("/?order=00000000-0000-4000-8000-000000000001");
  const bakery = page.getByRole("region", { name: "Bakery orders" });
  await expect(bakery.getByText("Practice orders only.")).toBeVisible();
  await expect(bakery.getByRole("heading", { name: "What to bake" })).toBeVisible();
  await expect(bakery.getByRole("complementary", { name: "Selected details" }).getByText("Sample buyer", { exact: true })).toBeVisible();
  await expect(bakery.getByRole("complementary", { name: "Selected details" }).getByText("2 × Chocolate chip cookie box")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await bakery.getByText("Pack order", { exact: true }).click();
  await expect(bakery.getByRole("spinbutton", { name: "Used Six-cookie carton (each)" })).toHaveValue("2");
  await bakery.getByRole("button", { name: "Record packaging used" }).click();
  await expect(bakery.getByText("Packaging complete", { exact: true })).toBeVisible();
  await bakery.getByRole("button", { name: "Mark pickup complete" }).click();
  const allPickups = bakery.getByText("See all pickups", { exact: true });
  if (await allPickups.isVisible()) await allPickups.click();
  await expect(bakery.getByText("No pickups waiting.", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(bakery.getByText("No open confirmed orders.")).toBeVisible();
  await bakery.getByText("Completed pickups", { exact: true }).filter({ visible: true }).click();
  await expect(bakery.getByText("Sample buyer", { exact: false }).filter({ visible: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Recipes" }).click();
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
});

test("desktop keeps the bake list and pickup schedule side by side", async ({ page }, info) => {
  test.skip(info.project.name !== "iPad viewport", "Desktop is checked once.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const bake = page.getByRole("heading", { name: "What to bake" });
  const pickup = page.getByRole("heading", { name: "Pickups", exact: true });
  await expect(bake).toBeVisible();
  await expect(pickup).toBeVisible();
  const first = await bake.boundingBox();
  const second = await pickup.boundingBox();
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(second!.x).toBeGreaterThan(first!.x);
  expect(Math.abs(second!.y - first!.y)).toBeLessThan(1);
});
