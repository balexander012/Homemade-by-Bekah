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
  function place(versionId: string, name: string, step: Step, end: number, minutes: number) {
    const resource = step.kind === "Oven" ? oven : step.kind === "Work" ? hands : undefined;
    const setup = step.kind === "Oven" ? ovenSetupMinutes : 0;
    if (resource) {
      resource.sort((a, b) => b.end - a.end);
      for (const booked of resource) {
        if (booked.start - booked.setup >= end) continue;
        if (booked.end <= end - minutes - setup) break;
        end = booked.start - booked.setup;
      }

    }
    const task = { versionId, name, step, start: end - minutes, end, setup };
    resource?.push(task);
    tasks.push(task);
    return task.start - setup;
  }

  for (const recipe of recipes.toReversed()) {
    let end = 0;
    for (const { step, minutes } of recipe.steps.toReversed()) end = place(recipe.id, recipe.name, step, end, minutes);
  }

  oven.sort((a, b) => a.start - b.start);
  for (let index = 1; index < oven.length; index++) {
    const prior = oven[index - 1], task = oven[index];
    if (task.step.temperature && prior.step.temperature === task.step.temperature &&
      task.start - prior.end <= ovenSetupMinutes) task.setup = 0;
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
