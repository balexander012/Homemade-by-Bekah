import { productionPlan, type Dashboard } from "./bakery-orders";
import { addDays, easternDate, type Library, type Selection } from "./domain";

export function smartBakeOrders(data: Dashboard, library: Library) {
  return productionPlan(data, library).orders.flatMap((order) => {
    if (order.kitchen_state === "ready" || order.packing?.state === "packed" ||
      (order.status === "refunded" && order.refund >= order.total)) return [];
    const plan = productionPlan({ ...data, orders: [order] }, library);
    const recipes = plan.bakes.flatMap(({ versionId, unplanned, planned, review }) =>
      !review && unplanned + planned > 0 ? [{ versionId, target: unplanned + planned }] : []);
    const issues = [...new Set([
      ...plan.unmapped.map(({ label }) => label + " needs a verified recipe mapping"),
      ...plan.bakes.filter(({ review }) => review).map(({ name }) => name + " needs production review"),
    ])];
    return recipes.length || issues.length ? [{ order, recipes, issues }] : [];
  });
}

export function orderBakeSelections(orders: ReturnType<typeof smartBakeOrders>): Selection[] {
  const quantities = new Map<string, number>();
  for (const { recipes } of orders) {
    for (const { versionId, target } of recipes) quantities.set(versionId, (quantities.get(versionId) ?? 0) + target);
  }
  return Array.from(quantities, ([versionId, target]) => ({ versionId, target }));
}

export function suggestedBakeDate(pickup: string, today: string) {
  const dayBeforePickup = addDays(easternDate(new Date(pickup)), -1);
  return dayBeforePickup < today ? today : dayBeforePickup;
}
