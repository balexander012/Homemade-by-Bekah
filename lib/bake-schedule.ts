import type { Selection, Step, Version } from "./domain";

const ovenSetupMinutes = 15;
const estimatedWorkMinutes = 5;

type Batch = Selection & { completed?: string[] };
type BakeTask = { versionId: string; name: string; step: Step; start: number; end: number; setup: number };

export function buildBakeSchedule(batches: Batch[], versions: Version[]) {
  const byVersion = new Map(versions.map((version) => [version.id, version]));
  const untimed = new Set<string>();
  const estimated = new Set<string>();
  const scaled = new Set<string>();
  const recipes = batches.flatMap((batch) => {
    const recipe = byVersion.get(batch.versionId)?.document;
    if (!recipe) return [];
    const steps = recipe.steps.filter((step) => !batch.completed?.includes(step.id)).map((step) => {
      if (!step.minutes && step.kind === "Work") estimated.add(recipe.name);
      if (!step.minutes && step.kind !== "Work") untimed.add(recipe.name);
      return { step, minutes: step.minutes ?? (step.kind === "Work" ? estimatedWorkMinutes : 0) };
    });
    if (batch.target && recipe.yieldLow && batch.target > recipe.yieldLow && steps.some(({ step }) => step.kind === "Oven"))
      scaled.add(recipe.name);
    return [{ id: batch.versionId, name: recipe.name, steps,
      duration: steps.reduce((sum, { step, minutes }) => sum + minutes + (step.kind === "Oven" ? ovenSetupMinutes : 0), 0) }];
  }).sort((a, b) => b.duration - a.duration);

  const hands: BakeTask[] = [];
  const oven: BakeTask[] = [];
  const tasks: BakeTask[] = [];
  function ovenSlot(step: Step, latestEnd: number, minutes: number) {
    const temperature = step.temperature;
    for (let index = oven.length; index >= 0; index--) {
      const previous = oven[index - 1];
      const next = oven[index];
      const matchesNext = temperature !== undefined && temperature === next?.step.temperature;
      const end = next ? Math.min(latestEnd, next.start - (matchesNext ? 0 : ovenSetupMinutes)) : latestEnd;
      const start = end - minutes;
      const isWarm = previous && temperature !== undefined && temperature === previous.step.temperature &&
        start - previous.end <= ovenSetupMinutes;
      const setup = isWarm ? 0 : ovenSetupMinutes;
      if (previous && start - setup < previous.end) continue;
      if (next) next.setup = matchesNext && next.start - end <= ovenSetupMinutes ? 0 : ovenSetupMinutes;
      return { start, end, setup, index };
    }
    throw new Error("No oven slot found.");
  }

  function place(versionId: string, name: string, step: Step, end: number, minutes: number) {
    if (step.kind === "Oven") {
      const { index, ...slot } = ovenSlot(step, end, minutes);
      const task = { versionId, name, step, ...slot };
      oven.splice(index, 0, task);
      tasks.push(task);
      return task.start - task.setup;
    }
    if (step.kind === "Work") {
      hands.sort((a, b) => b.end - a.end);
      for (const booked of hands) {
        if (booked.start >= end) continue;
        if (booked.end <= end - minutes) break;
        end = booked.start;
      }
    }
    const task = { versionId, name, step, start: end - minutes, end, setup: 0 };
    if (step.kind === "Work") hands.push(task);
    tasks.push(task);
    return task.start;
  }

  for (const recipe of recipes.toReversed()) {
    let end = 0;
    for (const { step, minutes } of recipe.steps.toReversed()) end = place(recipe.id, recipe.name, step, end, minutes);
  }

  const offset = -Math.min(0, ...tasks.map((task) => task.start - task.setup));
  return {
    minutes: offset,
    tasks: tasks.map((task) => ({ ...task, start: task.start + offset, end: task.end + offset }))
      .sort((a, b) => a.start - a.setup - (b.start - b.setup) ||
        recipes.findIndex((recipe) => recipe.id === a.versionId) - recipes.findIndex((recipe) => recipe.id === b.versionId)),
    untimed: [...untimed], estimated: [...estimated], scaled: [...scaled],
  };
}
