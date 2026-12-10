"use client";

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bakeryRequest } from "@/lib/bakery-client";
import { easternInput, easternInstant, pickupLabel, type Dashboard } from "@/lib/bakery-orders";
import { buildBakeSchedule } from "@/lib/bake-schedule";
import { easternDate, newSession } from "@/lib/domain";
import { recordsOf } from "@/lib/store";
import { orderBakeSelections, smartBakeOrders, suggestedBakeDate } from "@/lib/smart-bake-orders";
import type { WorkspaceStore } from "@/lib/use-workspace";
import { Button, Field, Heading, message } from "./ui";

export function SmartOrderSetup({ client, workspace, today, store, close, started, ordersPage }: {
  client: SupabaseClient; workspace: string; today: string; store: WorkspaceStore;
  close: () => void; started: (id: string) => void; ordersPage: () => void;
}) {
  const [data, setData] = useState<Dashboard>();
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [excluded, setExcluded] = useState<string[]>([]);
  const [dateOverride, setDateOverride] = useState("");
  const [timeOverride, setTimeOverride] = useState("");
  const [saving, setSaving] = useState(false);
  const sessionOrders = new Set(recordsOf(store.records, "session").flatMap(({ document }) =>
    !document.cleared && document.status === "Active" ? document.smartPlan?.orderIds ?? [] : []));
  useEffect(() => {
    const controller = new AbortController();
    void bakeryRequest<{ data: Dashboard }>(client, workspace, "dashboard", undefined, controller.signal)
      .then(({ data }) => { if (!controller.signal.aborted) { setData(data); setLoadError(""); } })
      .catch((cause) => { if (!controller.signal.aborted) setLoadError(message(cause)); });
    return () => controller.abort();
  }, [client, workspace, attempt]);
  const orders = data ? smartBakeOrders(data, store.library) : [];
  const selected = orders.filter(({ order }) => !excluded.includes(order.id) && !sessionOrders.has(order.id));
  const runnable = selected.filter(({ recipes }) => recipes.length > 0);
  const selections = orderBakeSelections(runnable);
  const schedule = buildBakeSchedule(selections, store.library.versions);
  const pickup = selected[0]?.order.pickup_at;
  const bakeDate = dateOverride || (pickup ? suggestedBakeDate(pickup, today) : today);
  const pickupDay = pickup ? easternInput(pickup) : "";
  const defaultFinish = pickup && pickupDay.startsWith(bakeDate + "T")
    ? easternInput(new Date(Date.parse(pickup) - 60 * 60_000).toISOString()).slice(11) : "17:00";
  const finishTime = timeOverride || defaultFinish;
  let finish: string | undefined;
  try { if (bakeDate && finishTime) finish = easternInstant(bakeDate + "T" + finishTime); } catch { /* The input can be edited. */ }
  const afterPickup = Boolean(finish && pickup && Date.parse(finish) >= Date.parse(pickup));
  const start = finish && selections.length && schedule.minutes
    ? new Date(Date.parse(finish) - Math.ceil(schedule.minutes) * 60_000).toISOString() : undefined;
  const tooLarge = selections.length > 20 || selections.some(({ target }) => (target ?? 0) > 100000);
  const incomplete = runnable.some(({ issues }) => issues.length) || selected.some(({ recipes }) => !recipes.length);
  const estimate = schedule.untimed.length > 0 || schedule.scaled.length > 0;
  return <div className="stack">
    <Heading title="Start Smart Baking" />
    {loadError && <div className="notice error" role="alert"><p>{loadError}</p>
      <Button tone="secondary" onClick={() => { setLoadError(""); setAttempt(attempt + 1); }}>Retry orders</Button></div>}
    {!data && !loadError && <p role="status">Checking current orders…</p>}
    {data && <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      if (saving || !finish || afterPickup || !selections.length || tooLarge) return;
      setSaving(true);
      try {
        const readyOrders = runnable.map(({ order }) => order.id);
        started(store.put("session", { ...newSession("Smart Baking · Current orders", bakeDate, selections),
          mode: "Smart Baking", smartPlan: { finish, orderIds: readyOrders } }, undefined, true));
      } catch (cause) { setError(message(cause)); setSaving(false); }
    }}>
      <section className="panel stack compact">
        <h2>Orders to bake</h2>
        {orders.length === 0 && <p>No current orders have baking to plan.</p>}
        {orders.map(({ order, recipes, issues }) => <div key={order.id} className="row">
          <label className="check order-selection"><input type="checkbox" checked={selected.some((row) => row.order.id === order.id)}
            disabled={sessionOrders.has(order.id)} onChange={(event) => setExcluded((values) => event.target.checked ?
              values.filter((id) => id !== order.id) : [...values, order.id])} />
            <span><strong>{order.buyer}</strong> · {pickupLabel(order.pickup_at)}</span></label>
          {sessionOrders.has(order.id) && <small>Already in an active Smart Baking session.</small>}
          {recipes.map(({ versionId, target }) => {
            const recipe = store.library.versions.find(({ id }) => id === versionId)?.document;
            return <small className="block muted" key={versionId}>{recipe?.name} · {target} {recipe?.yieldUnit}</small>;
          })}
          {issues.map((issue) => <p className="warning" key={issue}>{issue}.</p>)}
        </div>)}
        {incomplete && <div><p className="notice warning">Only mapped quantities will be included. Review the flagged items separately.</p>
          <Button tone="ghost" onClick={ordersPage}>Review orders</Button></div>}
      </section>
      {selections.length > 0 && <section className="panel stack compact">
        <h2>Plan your bake</h2>
        <div className="cols">
          <Field label="Bake date"><input type="date" required value={bakeDate} onChange={(event) => setDateOverride(event.target.value)} /></Field>
          <Field label="Finish by (Eastern)"><input type="time" required value={finishTime} onChange={(event) => setTimeOverride(event.target.value)} /></Field>
        </div>
        {afterPickup && <p className="notice warning">Choose a finish time before the earliest selected pickup.</p>}
        {start && !afterPickup && <p><strong>{estimate ? "Preliminary start" : "Recommended start"}</strong> · {pickupLabel(start)} · about {Math.ceil(schedule.minutes)} min</p>}
        {start && easternDate(new Date(start)) < bakeDate && <p className="notice warning">This plan starts before your chosen bake date.</p>}
        {schedule.tasks.some(({ setup }) => setup > 0) && <p className="muted">The plan allows up to 15 minutes for oven warm-up or temperature changes.</p>}
        {schedule.estimated.length > 0 && <p className="muted">Untimed hands-on steps use five minutes each.</p>}
        {schedule.untimed.length > 0 && <p className="notice warning">Add missing rest, bake, or cooling times for {schedule.untimed.join(", ")} to get a complete estimate.</p>}
        {schedule.scaled.length > 0 && <p className="notice warning">Confirm tray capacity and extra oven runs for {schedule.scaled.join(", ")}. Extra runs are not included in the estimate.</p>}
        {start && <details><summary>See the baking timeline</summary>
          <ol className="bake-timeline">{schedule.tasks.map((task) => <li key={task.versionId + ":" + task.step.id}>
            <span><strong>{task.name}</strong><small>{task.step.instruction}</small>
              {task.setup > 0 && <small>Allow {task.setup} min to set the oven to {task.step.temperature ?? "the recipe temperature"}{task.step.temperature ? "°F" : ""}.</small>}</span>
            <small>{pickupLabel(new Date(Date.parse(start) + (task.start - task.setup) * 60_000).toISOString())}</small>
          </li>)}</ol>
        </details>}
      </section>}
      {tooLarge && <p className="notice warning">This bake is too large for one session. Deselect some orders and plan them separately.</p>}
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="sticky-actions"><Button tone="ghost" onClick={close}>Cancel</Button>
        <Button type="submit" disabled={saving || !finish || afterPickup || !selections.length || tooLarge}>Begin Smart Baking</Button></div>
    </form>}
  </div>;
}
