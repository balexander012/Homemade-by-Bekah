"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bakeryRequest } from "@/lib/bakery-client";
import { productionSchedule, type ProductionAction, type ProductionBatch, type ProductionRequirement } from "@/lib/bakery-production";
import { pickupLabel } from "@/lib/bakery-orders";
import { addDays, dateLabel, type Library } from "@/lib/domain";
import { Button, Field, message } from "./ui";
import styles from "./bakery-operations.module.css";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function BakeryProduction({ client, workspace, library, day, bake, selectedBatch }: {
  client: SupabaseClient | null; workspace: string; library: Library; day: string;
  selectedBatch?: string;
  bake: (batch: ProductionBatch, versionId: string) => void;
}) {
  const [requirements, setRequirements] = useState<ProductionRequirement[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const planRequest = useRef<{ payload: string; id: string } | null>(null);
  const focused = useRef<string | null>(null);
  const schedule = useMemo(() => productionSchedule(requirements ?? [], library.versions), [requirements, library]);
  const visible = schedule.filter(({ requirement, pickupDay, prep }) => requirement.needs_review ||
    prep.some((task) => task.day === day) || requirement.batches.some((batch) => batch.scheduled_on === day || batch.id === selectedBatch) ||
    pickupDay >= day && pickupDay <= addDays(day, 7));

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const snapshot = await bakeryRequest<{ requirements: ProductionRequirement[] }>(client, workspace, "production", undefined, signal);
      setRequirements(snapshot.requirements);
      setError("");
    } catch (failure) { if (!signal?.aborted) setError(message(failure)); }
  }, [client, workspace]);

  useEffect(() => {
    if (!client) return;
    const abort = new AbortController();
    void refresh(abort.signal);
    return () => abort.abort();
  }, [client, refresh]);
  useEffect(() => {
    if (!selectedBatch || !requirements || focused.current === selectedBatch) return;
    const panel = document.getElementById(`order-batch-${selectedBatch}`);
    if (!panel) return;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
    focused.current = selectedBatch;
  }, [requirements, selectedBatch]);

  async function save(action: ProductionAction, afterSave?: () => void) {
    setBusy(true); setError(""); setNotice("");
    try {
      const next = await bakeryRequest<{ requirements: ProductionRequirement[] }>(client, workspace, "production", action);
      setRequirements(next.requirements);
      setNotice(action.action === "review" ? "Revised production plan confirmed." : "Production batch saved.");
      if (action.action === "plan") planRequest.current = null;
      afterSave?.();
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  return <section className={`stack ${styles.operationalPage}`} aria-labelledby="bakery-production-title">
    <div className={`heading ${styles.operationHeading}`}><h2 id="bakery-production-title">Order production</h2>
      <Button tone="ghost" disabled={busy || !client} onClick={() => void refresh()}>Refresh production</Button></div>
    {error && <p role="alert" className="notice error">{error}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {!requirements && !error && <p>Checking production requirements…</p>}
    {requirements && !visible.length && <p>No mapped production due in the next seven days.</p>}
    {visible.map(({ requirement, pickupDay, prep, recipe, remaining, canPlan }) => <article key={requirement.id} className={`stack compact ${styles.listLine}`}>
      <div className="line"><h3>{recipe?.name ?? "Recipe version unavailable"}</h3>
        <strong className={styles.numeric}>{requirement.units_required} {recipe?.yieldUnit ?? "units"}</strong></div>
      <p>Pickup {pickupLabel(requirement.pickup_at)}{remaining > 0 && ` · ${remaining} left to plan`}</p>
      {requirement.needs_review && <div className="stack compact">
        <p className="notice warning">The order changed. Check batch dates and quantities before confirming.</p>
        <div><Button tone="secondary" disabled={busy} onClick={() => void save({
          action: "review", id: requirement.id, revision: requirement.revision,
        })}>Confirm reviewed batches</Button></div>
      </div>}
      {prep.length > 0 && <details className={styles.disclosure}><summary>Preparation dates</summary>
        <ul>{prep.map((task, index) => <li key={task.title + index}>{dateLabel(task.day)} · {task.title}</li>)}</ul>
      </details>}
      {remaining > 0 && !canPlan && <p>A tested recipe with an exact yield is required before planning this batch.</p>}
      {remaining > 0 && canPlan && !requirement.needs_review && <details className={styles.disclosure}><summary>Plan a batch</summary>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const input = { action: "plan" as const, requirement: requirement.id,
          target: Number(fields.get("target")), day: String(fields.get("day")), revision: requirement.revision };
        const payload = JSON.stringify(input);
        if (planRequest.current?.payload !== payload) planRequest.current = { payload, id: crypto.randomUUID() };
        void save({ ...input, id: planRequest.current.id });
      }}>
        <div className="cols">
          <Field label="Batch quantity"><input name="target" type="number" min="1" max={Math.min(remaining, 100000)}
            defaultValue={Math.min(remaining, 100000)} required /></Field>
          <Field label="Bake date"><input name="day" type="date" max={pickupDay} defaultValue={day <= pickupDay ? day : pickupDay} required /></Field>
        </div>
        <div><Button disabled={busy} type="submit">Plan batch</Button></div>
      </form></details>}
      {requirement.batches.filter((batch) => batch.status !== "canceled").map((batch) => <section className={`stack compact ${styles.listLine}`}
        key={batch.id + batch.revision} tabIndex={-1} id={`order-batch-${batch.id}`}>
        <div className="line"><h4>{batch.target} {recipe?.yieldUnit ?? "units"} · Bake {dateLabel(batch.scheduled_on)}</h4>
          <span className="muted">{batch.status === "active" ? "Baking" : batch.status === "planned" ? "Planned" : "Completed"}</span></div>
        {batch.status === "planned" && <>
          <details className={styles.disclosure}><summary>Move or cancel</summary>
          <form className="line" onSubmit={(event) => {
            event.preventDefault();
            void save({ action: "move", id: batch.id, revision: batch.revision,
              day: String(new FormData(event.currentTarget).get("date")) });
          }}>
            <Field label={batch.scheduled_locked ? "Locked bake date" : "Move bake date"}>
              <input name="date" type="date" defaultValue={batch.scheduled_on} max={pickupDay} required /></Field>
            <Button tone="secondary" type="submit" disabled={busy}>Save date</Button>
          </form>
          <div><Button tone="secondary" disabled={busy} onClick={() => {
            if (confirm("Cancel this planned batch?")) void save({ action: "cancel", id: batch.id, revision: batch.revision });
          }}>Cancel planned batch</Button></div>
          </details>
          <div className="actions">
            <Button tone="secondary" disabled={busy || requirement.needs_review || !canPlan}
              onClick={() => void save({ action: "start", id: batch.id, revision: batch.revision },
                () => bake(batch, requirement.version_id))}>Start production</Button>
          </div>
        </>}
        {batch.unknown_supplies.length > 0 && <p className="notice warning">Check manually {batch.unknown_supplies.join(", ")}.</p>}
        {batch.status === "active" && <>
          <div><Button tone="secondary" onClick={() => bake(batch, requirement.version_id)}>Open scaled bake</Button></div>
          {batch.allocations.length > 0 && !batch.usage_recorded_at && <details className={styles.disclosure}><summary>Record ingredients used</summary>
          <form className="stack" onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const usage = Object.fromEntries(batch.allocations.map((allocation) => [allocation.item, Number(fields.get(allocation.item))]));
            void save({ action: "record_usage", id: batch.id, revision: batch.revision, usage });
          }}>
            <div className="cols">{batch.allocations.map((allocation) => <Field key={allocation.item} label={`Used ${allocation.name} (${allocation.unit})`}>
              <input name={allocation.item} type="number" min="0" step="any" defaultValue={allocation.reserved} required /></Field>)}</div>
            <div><Button type="submit" disabled={busy}>Confirm inventory used</Button></div>
          </form></details>}
          <details className={styles.disclosure}><summary>Record yield and waste</summary>
          <form className="stack" onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            void save({ action: "complete", id: batch.id, revision: batch.revision,
              actual: Number(fields.get("actual")), waste: Number(fields.get("waste")) });
          }}>
            <div className="cols">
              <Field label="Actual yield"><input name="actual" type="number" min="0" max="100000" required /></Field>
              <Field label="Units lost to waste"><input name="waste" type="number" min="0" max="100000" defaultValue={0} required /></Field>
            </div>
            <div><Button type="submit" disabled={busy || batch.allocations.length > 0 && !batch.usage_recorded_at}>Record batch yield</Button></div>
          </form></details>
        </>}
        {batch.status === "complete" && <p>Yield {batch.actual_yield} · Waste {batch.yield_waste}</p>}
        {batch.material_cost && <p>
          {batch.material_cost.ingredientCents !== null
            ? <>{currency.format(batch.material_cost.ingredientCents / 100)} ingredients used
              {batch.material_cost.perUsableUnitCents !== null && ` · ${currency.format(batch.material_cost.perUsableUnitCents / 100)} per usable unit`}</>
            : <>Ingredient cost incomplete{batch.material_cost.knownIngredientCents !== null &&
                ` · ${currency.format(batch.material_cost.knownIngredientCents / 100)} recorded`}</>}
        </p>}
      </section>)}
    </article>)}
  </section>;
}
