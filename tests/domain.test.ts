import { describe, expect, it } from "vitest";
import { addDays, blankRecipe, clearBakingSession, currentSteps, isLaunchCheckSession, easternDate, easternTimeExists, eventSchema, formatAmount, newSession, nextStep, occurs, recipeInputs, recipeSchema, restoreBakingSession, scale, scaleBakeIngredient, sharedIngredients, sharedRecipePrep, sessionSchema, type Entry, type Ingredient, type Version } from "../lib/domain";
import { batterPerPan, roundCakeBatchFactor, roundCakeSource } from "../lib/cake-scaling";
import { buildBakeSchedule } from "../lib/bake-schedule";
import { generatedTasks, planTasks } from "../lib/plan";

const id = () => crypto.randomUUID();
const butter = { id: id(), name: "Unsalted butter", quantity: 240, unit: "g", preparation: "softened" } satisfies Ingredient;
const cookie = (name = "Cookie", temperature = 350): Version => ({
  id: id(), recipe_id: id(), created_at: "2026-11-21T12:00:00Z",
  document: { ...blankRecipe(name), status: "Ready for Testing", yieldLow: 24, ingredients: [butter],
    prep: [{ title: "Prepare dough", daysBefore: 1 }], steps: [
      { id: id(), instruction: "Chill", kind: "Rest", minutes: 10, ingredients: [butter.id] },
      { id: id(), instruction: "Bake", kind: "Oven", minutes: 10, temperature, ingredients: [] },
    ] },
});

describe("New York planning", () => {
  it("handles DST boundaries and validates civil dates", () => {
    expect(easternDate(new Date("2026-03-08T04:59:59Z"))).toBe("2026-03-07");
    expect(easternDate(new Date("2026-03-08T05:00:00Z"))).toBe("2026-03-08");
    expect(easternDate(new Date("2026-11-01T04:30:00Z"))).toBe("2026-11-01");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
    expect(easternTimeExists("2026-03-08", "02:30")).toBe(false);
    expect(easternTimeExists("2026-11-01", "01:30")).toBe(true);
    expect(eventSchema.safeParse({ date: "2026-02-30" }).success).toBe(false);
  });
  it("recurs on civil dates and skips cancelled occurrences", () => {
    const event = eventSchema.parse({ title: "Test", date: "2026-03-06", category: "Recipe testing", status: "Scheduled", recipes: [], notes: "", recurrence: "Weekly", until: "2026-03-27", excludedDates: ["2026-03-20"] });
    expect(occurs(event, "2026-03-13")).toBe(true);
    expect(occurs(event, "2026-03-20")).toBe(false);
    expect(occurs(event, "2026-04-03")).toBe(false);
  });
  it("keeps completed prep tied to a rescheduled event without duplicating it", async () => {
    const version = cookie();
    const entry: Entry<"event"> = { id: id(), kind: "event", revision: 0, document: {
      title: "Cookie photography", date: "2026-11-27", status: "Scheduled", category: "Product photography",
      recipes: [{ versionId: version.id, target: 5 }], recurrence: "None", notes: "", excludedDates: [],
    } };
    const initial = await planTasks([entry], [], [version], "2026-11-26", 3);
    const first = initial.find((item) => item.document.title === "Prepare dough · Cookie")!;
    const moved = await planTasks([{ ...entry, document: { ...entry.document, date: "2026-11-28" } }],
      [{ ...first, document: { ...first.document, status: "Done" } }], [version], "2026-11-26", 3);
    expect(moved.filter((item) => item.document.title === first.document.title)).toEqual([
      { ...first, document: { ...first.document, date: "2026-11-27", status: "Done" } },
    ]);
  });
});

describe("QA record visibility", () => {
  it("excludes known launch checks without hiding actual baking sessions", () => {
    expect(isLaunchCheckSession("Launch check — butter batch A")).toBe(true);
    expect(isLaunchCheckSession("Launch check – two-batch workflow")).toBe(true);
    expect(isLaunchCheckSession("LAUNCH CHECK: staging")).toBe(true);
    expect(isLaunchCheckSession("Bake Jumbo Chocolate Chip, S'mores Cookies and Cinnamon Rolls")).toBe(false);
    expect(isLaunchCheckSession("Launching chocolate cookies")).toBe(false);
  });
});

describe("guided baking", () => {
  it("scales 24 to 5 without altering the original and warns about unknown egg weights", () => {
    const recipe = cookie().document;
    expect(formatAmount(scale(butter, recipe, 5))).toBe("50 g");
    expect(recipe.ingredients[0].quantity).toBe(240);
    const egg = { ...butter, name: "Egg", unit: "whole", quantity: 2 };
    expect(scale(egg, recipe, 5).warning).toContain("verified weight");
    expect(formatAmount(scale({ ...egg, gramsPerUnit: 48 }, recipe, 5))).toBe("20 g");
    expect(scale(egg, { ...recipe, yieldHigh: 30 }, 5).warning).toContain("range");
  });
  it("formats kitchen measures as fractions without rounding nonstandard quantities", () => {
    const recipe = { yieldLow: 1, yieldHigh: undefined };
    const amount = (quantity: number, unit: string) =>
      formatAmount(scale({ id: id(), name: "Ingredient", quantity, unit, preparation: "" }, recipe, null));
    expect(amount(0.75, "cup")).toBe("¾ cup");
    expect(amount(0.5, "cup")).toBe("½ cup");
    expect(amount(1.25, "cup")).toBe("1¼ cups");
    expect(amount(2.5, "teaspoon")).toBe("2½ teaspoons");
    expect(amount(1, "tablespoon")).toBe("1 tablespoon");
    expect(amount(0.333333333, "cup")).toBe("⅓ cup");
    expect(amount(0.31, "cup")).toBe("0.31 cup");
    expect(amount(50, "g")).toBe("50 g");
    expect(amount(2.5, "tsp")).toBe("2½ tsp");
  });
  it("uses measured dough for finished targets and retains the source batch measurements", () => {
    const recipe = { ...cookie().document, yieldLow: 33, yieldHigh: 34, doughYield: { batchGrams: 300, portionGrams: 9 } };
    expect(recipeSchema.safeParse(recipe).success).toBe(true);
    expect(recipeSchema.safeParse({ ...recipe, doughYield: { batchGrams: 300, portionGrams: 301 } }).success).toBe(false);
    expect(formatAmount(scale(butter, recipe, null))).toBe("240 g");
    const scaled = scale(butter, recipe, 15);
    expect(formatAmount(scaled)).toBe("108 g");
    expect(scaled.amount?.eq(scaled.upper!)).toBe(true);
    expect(scaled.warning).not.toContain("range");
  });
  it("scales cake layers by area, count, and depth while keeping frosting and pan fill separate", () => {
    const record = cookie("Cake fixture");
    const frosting = { ...butter, id: id(), name: "Powdered sugar", component: "Lemon frosting", quantity: 240 };
    const batter = { ...butter, component: "Cake layers", quantity: 360 };
    record.document = { ...record.document, category: "Cakes", yieldLow: 3, yieldUnit: "8-inch layers", ingredients: [batter, frosting] };
    const source = roundCakeSource(record.document)!;
    expect(source).toEqual({ diameter: 8, layers: 3 });
    expect(roundCakeBatchFactor(source, { diameter: 10, layers: 2 })?.mul(3).toNumber()).toBe(3.125);
    expect(roundCakeBatchFactor(source, { diameter: 8, layers: 3, originalDepth: 1, depth: 2 })?.toNumber()).toBe(2);
    expect(roundCakeBatchFactor(source, { diameter: 8, layers: 3, depth: 2 })).toBeNull();
    expect(batterPerPan(375, 2, 180)?.exceedsCapacity).toBe(true);
    expect(batterPerPan(375, 2, 200)?.amount.toNumber()).toBe(187.5);
    const selection = { versionId: record.id, target: 3.125, frostingTarget: 1.5 };
    expect(scaleBakeIngredient(batter, record.document, selection).amount?.toNumber()).toBe(375);
    expect(scaleBakeIngredient(frosting, record.document, selection).amount?.toNumber()).toBe(120);
    const session = sessionSchema.parse(newSession("Cake fixture", "2026-12-07", [selection]));
    expect(sharedIngredients(session.recipes, [record]).map((row) => row.total?.amount.toNumber())).toEqual([375,120]);
  });
  it("combines identical preparation and keeps different butter and preparations separate", () => {
    const a = cookie("A");
    const b = cookie("B");
    b.document.ingredients = [butter, { ...butter, preparation: "melted" }, { ...butter, name: "Salted butter" }];
    const rows = sharedIngredients([{ versionId: a.id, target: 5 }, { versionId: b.id, target: 5 }], [a, b]);
    expect(rows).toHaveLength(3);
    expect(rows[0].allocations.map((item) => item.recipe)).toEqual(["A", "B"]);
    expect(formatAmount(rows[0].total!)).toBe("100 g");
  });
  it("combines four mini-cookie portions into one measured master batch", () => {
    const master = cookie("Mini cookie dough");
    master.document = { ...master.document, status: "Tested", batchWeightGrams: 1006, equipment: ["Mixing bowl"] };
    const portion = { ...butter, name: "Master dough", preparation: "", quantity: 251.5, subrecipeVersionId: master.id };
    const flavors = ["Chocolate chip", "M&M", "Chocolate espresso", "Birthday cake"].map((name) => {
      const flavor = cookie(name);
      return { ...flavor, document: { ...flavor.document, ingredients: [portion] } };
    });
    const selections = flavors.map((version) => ({ versionId: version.id, target: null }));
    const prep = sharedRecipePrep(selections, [master, ...flavors]);
    expect(prep.components.get(master.id)?.batches.toNumber()).toBe(1);
    expect(prep.ingredients.map((item) => [item.name, item.total?.amount.toNumber()])).toEqual([["Unsalted butter", 240]]);
    expect(prep.equipment).toContain("Mixing bowl");
    const noMeasuredWeight = { ...master.document, batchWeightGrams: undefined };
    const linked = new Map([[master.id, noMeasuredWeight]]);
    const input = (unit: string, quantity: number) => recipeInputs({ ...flavors[0].document,
      ingredients: [{ ...portion, unit, quantity }] }, { target: null }, linked);
    expect(input("batch", 0.25).ingredients[0].measurement.amount?.toNumber()).toBe(60);
    expect(input("g", 251.5).ingredients[0].measurement).toMatchObject({ amount: null, warning: expect.stringContaining("verified full batch weight") });
    expect(input("batch", 0.25).ingredients[0].daysBefore).toBe(2);
    const event: Entry<"event"> = { id: id(), kind: "event", revision: 0, document: {
      title: "Mini cookie jars", date: "2026-12-12", category: "Recipe testing", status: "Scheduled",
      recipes: selections, notes: "", recurrence: "None", excludedDates: [],
    } };
    const tasks = generatedTasks([event], [master, ...flavors], "2026-12-10", 3);
    expect(tasks.filter((row) => row.document.title === "Prepare dough · Mini cookie dough").map((row) => row.document.date))
      .toEqual(["2026-12-10"]);
  });
  it("coordinates rest timers and oven conflicts without completing steps automatically", () => {
    const versions = [cookie("A"), cookie("B", 400), cookie("C")];
    const session = newSession("Bake", "2026-11-22", versions.map(({ id }) => ({ versionId: id, target: 5 })));
    session.mode = "Smart Baking";
    const [a, b, c] = versions;
    const now = Date.now();
    session.timers.push({ id: id(), versionId: a.id, stepId: a.document.steps[0].id, start: now, deadline: now + 600000, label: "Chill A", cancelled: false });
    expect(nextStep(session, versions, now)?.version.id).toBe(b.id);
    expect(currentSteps(session, versions, now + 600001)[0].step.kind).toBe("Rest");
    session.recipes[0].completed.push(a.document.steps[0].id);
    session.recipes[1].completed.push(b.document.steps[0].id);
    session.timers.push({ id: id(), versionId: a.id, stepId: a.document.steps[1].id, start: now, deadline: now + 600000, label: "Bake A", cancelled: false });
    expect(nextStep(session, versions, now)?.version.id).toBe(c.id);
  });
  it("plans a long proof first and fits a shorter bake around one oven with different temperatures", () => {
    const long = cookie("Bread", 425);
    const short = cookie("Cookies", 350);
    long.document.steps[0].minutes = 120;
    for (const version of [long, short]) version.document.steps.push({
      id: id(), instruction: "Cool", kind: "Cool", minutes: 25, ingredients: [],
    });
    const batches = [short, long].map(({ id }) => ({ versionId: id, target: null }));
    const result = buildBakeSchedule(batches, [short, long]);
    expect(result.tasks[0].name).toBe("Bread");
    const bake = result.tasks.filter(({ step }) => step.kind === "Oven");
    expect(bake[0].end).toBeLessThanOrEqual(bake[1].start - bake[1].setup);
    expect(bake.map(({ setup }) => setup)).toEqual([15, 15]);
    expect(result.minutes).toBeLessThan(120 + 10 + 10 + 10 + 25 + 25 + 30);
    short.document.steps[1].temperature = 425;
    const sameTemperature = buildBakeSchedule(batches, [short, long]).tasks.filter(({ step }) => step.kind === "Oven");
    expect(sameTemperature[0].end).toBe(sameTemperature[1].start);
    expect(sameTemperature[1].setup).toBe(0);
    const session = newSession("Order bake", "2026-12-11", batches);
    session.mode = "Smart Baking";
    expect(nextStep(session, [short, long], 0)?.version.id).toBe(long.id);
    long.document.steps[0].minutes = undefined;
    expect(buildBakeSchedule(batches, [short, long]).untimed).toEqual(["Bread"]);
  });
  it("prevents incomplete reference recipes from becoming baking-ready", () => {
    expect(recipeSchema.safeParse({ ...blankRecipe("Reference"), status: "Ready for Testing" }).success).toBe(false);
    expect(recipeSchema.safeParse(cookie().document).success).toBe(true);
  });
});

describe("reversible session clearing", () => {
  it("hides test progress, stops timers and preserves recipe selections and completed steps", () => {
    const version = cookie("Test cookie");
    const session = newSession("Test cookies", "2026-11-22", [{ versionId: version.id, target: null }]);
    session.recipes[0].completed.push(version.document.steps[0].id);
    session.timers = [{
      id: id(), versionId: version.id, stepId: version.document.steps[1].id,
      label: "Test timer", start: 100, deadline: 30100, cancelled: false,
    }];
    const cleared = clearBakingSession(session);
    expect(session.cleared).toBeUndefined();
    expect(session.timers[0].cancelled).toBe(false);
    expect(cleared.cleared).toBe(true);
    expect(cleared.timers[0].cancelled).toBe(true);
    expect(cleared.recipes).toEqual(session.recipes);
    expect(sessionSchema.parse(cleared).cleared).toBe(true);
    const restored = restoreBakingSession(cleared);
    expect(restored.cleared).toBe(false);
    expect(restored.recipes).toEqual(session.recipes);
    expect(restored.timers[0].cancelled).toBe(true);
  });
});
