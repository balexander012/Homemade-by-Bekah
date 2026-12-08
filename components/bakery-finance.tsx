"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bakeryRequest } from "@/lib/bakery-client";
import { financeCsv, financePeriod, manualMoneyCategories, materialCostsCsv, salesByProduct, type FinanceSummary, type MaterialCosts } from "@/lib/bakery-finance";
import { addDays, dateLabel, easternDate } from "@/lib/domain";
import { Button, Field, message } from "./ui";

const formatted = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usd = (value: number | null | undefined) => value == null ? "Unknown" : formatted.format(value / 100);

export function BakeryFinance({ client, workspace, back }: {
  client: SupabaseClient | null; workspace: string; back: () => void;
}) {
  const [period, setPeriod] = useState(() => ({ from: addDays(easternDate(), -29), through: easternDate() }));
  const [summary, setSummary] = useState<FinanceSummary>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ data: string; id: string } | null>(null);
  const products = useMemo(() => salesByProduct(summary?.productSales ?? []), [summary]);

  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true); setError("");
    try {
      setSummary(await bakeryRequest<FinanceSummary>(client, workspace, "finance?" + new URLSearchParams(period), undefined, signal));
    } catch (failure) { if (!signal?.aborted) setError(message(failure)); }
    finally { if (!signal?.aborted) setBusy(false); }
  }, [client, workspace, period]);
  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [client, load]);

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const tax = String(fields.get("tax") ?? "").trim();
    const data = {
      day: String(fields.get("day")), category: String(fields.get("category")), memo: String(fields.get("memo")),
      cents: Math.round(Number(fields.get("amount")) * 100), taxCents: tax ? Math.round(Number(tax) * 100) : undefined,
    };
    const canonical = JSON.stringify(data);
    if (operation.current?.data !== canonical) operation.current = { data: canonical, id: crypto.randomUUID() };
    setBusy(true); setError(""); setNotice("");
    try {
      await bakeryRequest(client, workspace, "finance", { ...data, id: operation.current.id });
      operation.current = null;
      form.reset();
      setNotice("Entry saved.");
      await load();
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  async function costChange(input: object) {
    setBusy(true); setError(""); setNotice("");
    try {
      await bakeryRequest(client, workspace, "finance", input);
      setNotice("Inventory costing saved.");
      await load();
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  function download(csv: string, name: string) {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `bekah-${name}-${period.from}-to-${period.through}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  return <section className="stack" aria-labelledby="bakery-finance-title">
    <div className="heading"><h1 id="bakery-finance-title">Sales and costs</h1><Button tone="secondary" onClick={back}>Back to Home</Button></div>
    {error && <p role="alert" className="notice error">{error}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <form className="actions" onSubmit={(event) => {
      event.preventDefault();
      const next = financePeriod.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
      if (!next.success) { setError("Choose a date range of one year or less."); return; }
      setSummary(undefined); setPeriod(next.data);
    }}>
      <Field label="From"><input type="date" name="from" defaultValue={period.from} required /></Field>
      <Field label="Through"><input type="date" name="through" defaultValue={period.through} required /></Field>
      <Button type="submit" disabled={busy || !client}>View period</Button>
    </form>
    {busy && !summary && <p role="status">Loading financial records…</p>}
    {summary && <>
      <div><Button tone="secondary" onClick={() => download(financeCsv(summary), "sales")}>Download CSV</Button></div>
      {(summary.missingPaymentRecords > 0 || summary.undatedPayments > 0 || summary.unmatchedRefunds > 0 || summary.square.feeMissing > 0 ||
        summary.square.taxMissing > 0 || summary.inventoryPurchases.unpriced > 0) &&
        <div className="notice warning"><strong>Some records still need reconciliation.</strong>
          <ul>{summary.missingPaymentRecords > 0 && <li>{summary.missingPaymentRecords} imported orders lack financial snapshots.</li>}
            {summary.undatedPayments > 0 && <li>{summary.undatedPayments} payments have no recorded charge date.</li>}
            {summary.unmatchedRefunds > 0 && <li>{summary.unmatchedRefunds} payments have refunds without a complete record match.</li>}
            {summary.square.feeMissing > 0 && <li>Fees are missing for {summary.square.feeMissing} payments in this period.</li>}
            {summary.square.taxMissing > 0 && <li>Tax totals are missing for {summary.square.taxMissing} payments in this period.</li>}
            {summary.inventoryPurchases.unpriced > 0 && <li>{summary.inventoryPurchases.unpriced} inventory receipts are missing costs.</li>}</ul>
        </div>}
      <div className="cols">
        <section className="panel stack"><h2>Square sales</h2><dl>
          <dt>Total charged</dt><dd>{usd(summary.square.collected)}</dd>
          <dt>Tax collected in matched records</dt><dd>{usd(summary.square.tax)}</dd>
          <dt>Tips</dt><dd>{usd(summary.square.tips)}</dd>
          <dt>Discounts</dt><dd>{usd(summary.square.discounts)}</dd>
          <dt>Processing fees in matched records</dt><dd>{usd(summary.square.fees)}</dd>
        </dl></section>
        <section className="panel stack"><h2>Refunds and spending</h2><dl>
          <dt>Verified Square refunds in this period</dt><dd>{usd(summary.refunds.refunded)}</dd>
          <dt>Refund fee adjustments reported</dt><dd>{usd(summary.refunds.feeAdjustments)}</dd>
          <dt>Inventory purchases at known prices</dt><dd>{usd(summary.inventoryPurchases.total)}</dd>
          {manualMoneyCategories.map(([category, label]) => summary.manual[category] != null &&
            <div key={category}><dt>{label}</dt><dd>{usd(summary.manual[category])}</dd></div>)}
        </dl></section>
      </div>
      <section className="panel stack"><h2>Sales by product</h2>
        {summary.productSalesTruncated && <p>Choose a shorter period to include all product sales.</p>}
        {!products.length && <p>No matched product sales for these dates.</p>}
        {products.length > 0 && <ul>{products.map((row) => <li key={row.id}>{row.name} · {row.units} units
          · {usd(row.gross)} item sales · {usd(row.fees)} recorded fee share{row.incomplete && " · Fees incomplete"}</li>)}</ul>}
      </section>
      {summary.payouts && <section className="panel stack"><h2>Square deposits</h2>
        {summary.payouts.length ? <ul>{summary.payouts.map((entry) => <li key={entry.id}>
          {dateLabel(easternDate(new Date(entry.created_at)))} · {usd(entry.amount_cents)} · {entry.status}
          {entry.entries_complete && entry.amount_cents === entry.entry_total ? " · Entries match" : " · Entries need reconciliation"}
          {entry.unmatched_entries > 0 && ` · ${entry.unmatched_entries} entries without a linked sale`}
        </li>)}</ul> : <p>No imported deposits for these dates.</p>}
      </section>}
      {summary.costs && <section className="panel stack">
        <h2>Production costs</h2>
        {summary.costs.method ? <>
          <dl>
            <dt>Ingredients used</dt><dd>{usd(summary.costs.ingredientUse)}</dd>
            <dt>Packaging used</dt><dd>{usd(summary.costs.packagingUse)}</dd>
            <dt>Recorded waste and expiration</dt><dd>{usd(summary.costs.waste)}</dd>
          </dl>
          {summary.costs.unknownMovements > 0 && <p className="notice warning">{summary.costs.unknownMovements} stock movements still have unknown costs.</p>}
          {summary.costs.openingValuesNeeded.map((item) => <form className="stack" key={item.id} onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const inputs = { action: "opening_value", item: item.id, revision: item.revision,
              cents: Math.round(Number(fields.get("value")) * 100), note: String(fields.get("source")) };
            const key = JSON.stringify(inputs);
            if (operation.current?.data !== key) operation.current = { data: key, id: crypto.randomUUID() };
            void costChange({ ...inputs, id: operation.current.id });
          }}>
            <strong>{item.name} · {item.quantity} {item.unit} counted</strong>
            <div className="cols"><Field label="Verified value of current stock"><input name="value" type="number" min="0" step="0.01" required /></Field>
              <Field label="Cost source"><input name="source" minLength={3} maxLength={240} required /></Field></div>
            <div><Button tone="secondary" type="submit" disabled={busy}>Record opening value</Button></div>
          </form>)}
        </> : <>
          <p>Moving weighted average blends the recorded costs of stock on hand. Each batch retains its cost when ingredients are used.</p>
          <div><Button disabled={busy} onClick={() => {
            if (confirm("Approve moving weighted average for future inventory costs?"))
              void costChange({ action: "approve_costing", approved: true });
          }}>Approve costing method</Button></div>
        </>}
      </section>}
      {summary.materials && summary.costs?.method && <RecordedMaterials materials={summary.materials}
        download={() => download(materialCostsCsv(summary.materials!), "materials")} />}
      <section className="panel stack"><h2>Record a cash sale or expense</h2>
        <form className="stack" onSubmit={(event) => void record(event)}>
          <div className="cols">
            <Field label="Type"><select name="category">{manualMoneyCategories.map(([category, label]) => <option key={category} value={category}>{label}</option>)}</select></Field>
            <Field label="Date"><input name="day" type="date" defaultValue={easternDate()} required /></Field>
            <Field label="Amount"><input name="amount" type="number" min="0.01" step="0.01" required /></Field>
            <Field label="Tax included, if known"><input name="tax" type="number" min="0" step="0.01" /></Field>
            <Field label="Description"><input name="memo" maxLength={200} required /></Field>
          </div>
          <div><Button disabled={busy} type="submit">Save entry</Button></div>
        </form>
        {summary.entries.length > 0 && <details><summary>Manual entries</summary><ul>{summary.entries.map((entry) =>
          <li key={entry.id}>{dateLabel(entry.occurred_on)} · {entry.memo} · {usd(entry.cents)}</li>)}</ul></details>}
      </section>
    </>}
  </section>;
}

function RecordedMaterials({ materials, download }: { materials: MaterialCosts; download: () => void }) {
  return <section className="panel stack" aria-labelledby="recorded-materials-title">
    <div className="line"><h2 id="recorded-materials-title">Recorded material costs</h2>
      <Button tone="secondary" onClick={download}>Download material costs</Button></div>
    {(materials.batchesTruncated || materials.ordersTruncated) && <p>Choose a shorter date range to include every record.</p>}
    <details><summary>Batches by completion or usage date</summary>
      {materials.batches.length === 0 && <p>No batch costs recorded in this period.</p>}
      <ul>{materials.batches.map(({ id, at, name, cost }) => <li key={id}>
        {dateLabel(easternDate(new Date(at)))} · {name} · {cost.ingredientCents === null ? "Ingredient cost incomplete" : usd(cost.ingredientCents)}
        {cost.usableUnits !== null && ` · ${cost.usableUnits} usable units`}
        {cost.perUsableUnitCents !== null && ` · ${usd(cost.perUsableUnitCents)} per usable unit`}
      </li>)}</ul>
    </details>
    <details><summary>Orders by pickup date</summary>
      {materials.orders.length === 0 && <p>No orders in this period.</p>}
      <ul>{materials.orders.map(({ id, pickupAt, buyer, cost }) => <li key={id}>
        {dateLabel(easternDate(new Date(pickupAt)))} · {buyer} · {cost.materialsCents === null ? "Material cost incomplete" : usd(cost.materialsCents)}
        {cost.issues.length > 0 && <small> · {cost.issues.join(" · ")}</small>}
      </li>)}</ul>
    </details>
  </section>;
}
