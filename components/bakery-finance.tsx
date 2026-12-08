"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bakeryRequest } from "@/lib/bakery-client";
import { financeCsv, financePeriod, financeTimeline, manualMoneyCategories, materialCostsCsv, salesByCategory, salesByProduct, type FinanceSummary, type MaterialCosts } from "@/lib/bakery-finance";
import { addDays, dateLabel, easternDate } from "@/lib/domain";
import { notebookMoneyCsv } from "@/lib/notebook-costs";
import { Money, type MoneyData } from "./notebook/money";
import { PageHeader, PageSkeleton, Pill, SegmentedControl } from "./notebook/primitives";
import { designFinance, kitchenPreview } from "@/lib/design-preview";
import { Button, Field, message } from "./ui";
import styles from "./bakery-operations.module.css";

const formatted = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usd = (value: number | null | undefined) => value == null ? "Unknown" : formatted.format(value / 100);

export function BakeryFinance({ client, workspace, back }: {
  client: SupabaseClient | null; workspace: string; back: () => void;
}) {
  const [period, setPeriod] = useState(() => ({ from: easternDate().slice(0,7) + "-01", through: easternDate() }));
  const [money, setMoney] = useState<MoneyData>();
  const [moneyError, setMoneyError] = useState(false);
  const [activePeriod, setActivePeriod] = useState("This month");
  const [summary, setSummary] = useState<FinanceSummary>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ data: string; id: string } | null>(null);
  const products = useMemo(() => salesByProduct(summary?.productSales ?? []), [summary]);

  const preview = !client && kitchenPreview;

  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true); setError(""); setMoneyError(false);
    const query = new URLSearchParams(period);
    await Promise.all([
      bakeryRequest<FinanceSummary>(client, workspace, "finance?" + query, undefined, signal)
        .then((result) => { if (!signal?.aborted) setSummary(result); })
        .catch((failure) => { if (!signal?.aborted) setError(message(failure)); }),
      bakeryRequest<MoneyData>(client, workspace, "costs?" + query, undefined, signal)
        .then((result) => { if (!signal?.aborted) setMoney(result); })
        .catch(() => { if (!signal?.aborted) setMoneyError(true); }),
    ]);
    if (!signal?.aborted) setBusy(false);
  }, [client, workspace, period]);
  useEffect(() => {
    if (preview) {
      setSummary(designFinance(period.from, period.through));
      return;
    }
    if (!client) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [client, load, period, preview]);

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client) return;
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

  const today = easternDate();
  const periods = [
    { label: "7 days", from: addDays(today, -6), through: today },
    { label: "30 days", from: addDays(today, -29), through: today },
    { label: "This month", from: today.slice(0, 7) + "-01", through: today },
  ];

  function selectPeriod(next: typeof period, label = "Custom") {
    setActivePeriod(label);
    if (period.from === next.from && period.through === next.through) return;
    setSummary(undefined);
    setMoney(undefined);
    setPeriod(next);
  }

  return <section className={`stack finance-refined ${styles.operationalPage}`} aria-labelledby="bakery-finance-title">
    <PageHeader title={<span id="bakery-finance-title">Money</span>} eyebrow="Sales, costs and profit"
      action={<Pill tone="secondary" disabled={!money?.summary.rows.length} onClick={() => money && download(notebookMoneyCsv(money.summary),"orders")}>Download CSV</Pill>} />
    {preview && <p className="muted">Fictional records for preview.</p>}
    {!client && !preview && <p>Sign in to see sales and costs.</p>}
    {error && <p role="alert" className="notice error">The transaction records could not load. <Button tone="secondary" onClick={() => void load()}>Try again</Button></p>}
    {moneyError && <p role="alert" className="notice warning">Sales and costs could not load. <Button tone="secondary" onClick={() => void load()}>Try again</Button></p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <SegmentedControl label="Report period" value={activePeriod} options={periods.map(({ label }) => ({ value: label, label }))}
      onChange={(label) => { const entry = periods.find((item) => item.label === label); if (entry) selectPeriod({ from: entry.from, through: entry.through }, label); }} />
    {busy && !money && <PageSkeleton label="Loading financial records" />}
    {money && <Money key={period.from + period.through} data={money} />}
    <details className={styles.disclosure}><summary>Choose dates</summary>
      <form className="actions" key={period.from + period.through} onSubmit={(event) => {
        event.preventDefault();
        const next = financePeriod.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
        if (!next.success) { setError("Choose a date range of one year or less."); return; }
        selectPeriod(next.data);
      }}>
        <Field label="From"><input type="date" name="from" defaultValue={period.from} required /></Field>
        <Field label="Through"><input type="date" name="through" defaultValue={period.through} required /></Field>
        <Button type="submit" tone="secondary" disabled={busy || (!client && !preview)}>View period</Button>
      </form>
    </details>

    {summary && <details className={styles.disclosure}><summary>Transaction records and accounting</summary><div className="stack">
      <section className={`stack compact ${styles.financeSummary}`} aria-label="Square payments">
        <p className="muted">{dateLabel(period.from, { month: "short", day: "numeric", year: "numeric" })}–{dateLabel(period.through, { month: "short", day: "numeric", year: "numeric" })}</p>
        <dl className={styles.summaryMetrics}>
          <div><dt>Charged through Square</dt><dd>{usd(summary.square.collected)}</dd></div>
          <div><dt>Verified refunds</dt><dd>{usd(summary.refunds.refunded)}</dd></div>
          <div><dt>Recorded fees</dt><dd>{usd(summary.square.fees)}</dd></div>
          <div><dt>Recorded customer tax</dt><dd>{usd(summary.square.tax)}</dd></div>
        </dl>
      </section>
      {(summary.missingPaymentRecords > 0 || summary.undatedPayments > 0 || summary.unmatchedRefunds > 0 || summary.square.feeMissing > 0 ||
        summary.square.taxMissing > 0 || summary.inventoryPurchases.unpriced > 0) &&
        <details className="notice warning"><summary>Some records need review</summary>
          <ul>{summary.missingPaymentRecords > 0 && <li>{summary.missingPaymentRecords} imported orders lack financial snapshots.</li>}
            {summary.undatedPayments > 0 && <li>{summary.undatedPayments} payments have no recorded charge date.</li>}
            {summary.unmatchedRefunds > 0 && <li>{summary.unmatchedRefunds} payments have refunds without a complete record match.</li>}
            {summary.square.feeMissing > 0 && <li>Fees are missing for {summary.square.feeMissing} payments in this period.</li>}
            {summary.square.taxMissing > 0 && <li>Tax totals are missing for {summary.square.taxMissing} payments in this period.</li>}
            {summary.inventoryPurchases.unpriced > 0 && <li>{summary.inventoryPurchases.unpriced} inventory receipts are missing costs.</li>}</ul>
        </details>}
      <MoneyOverview summary={summary} period={period} products={products} />
      <section className="stack money-surface"><h2>Sales by product</h2>
        {summary.productSalesTruncated && <p>Choose a shorter period to include all product sales.</p>}
        {!products.length && <p className="muted">No matched product sales for these dates.</p>}
        {products.length > 0 && <table className={styles.moneyTable}>
          <thead><tr><th scope="col">Product</th><th scope="col">Sold</th><th scope="col">Item sales</th><th scope="col">Fees</th></tr></thead>
          <tbody>{products.map((row) => <tr key={row.id}>
            <th scope="row">{row.name}</th><td>{row.units}</td><td>{usd(row.gross)}</td>
            <td>{row.incomplete ? "Incomplete" : usd(row.fees)}</td>
          </tr>)}</tbody>
        </table>}
      </section>
      <details className={styles.disclosure}><summary>Refunds, spending and other sales</summary>
        <dl className={styles.dataList}>
          <dt>Refund fee adjustments</dt><dd>{usd(summary.refunds.feeAdjustments)}</dd>
          <dt>Tips</dt><dd>{usd(summary.square.tips)}</dd>
          <dt>Discounts</dt><dd>{usd(summary.square.discounts)}</dd>
          <dt>Inventory purchases at known prices</dt><dd>{usd(summary.inventoryPurchases.total)}</dd>
          {manualMoneyCategories.map(([category, label]) => summary.manual[category] != null &&
            <div key={category}><dt>{label}</dt><dd>{usd(summary.manual[category])}</dd></div>)}
        </dl>
      </details>
      {summary.payouts && <details className={styles.disclosure}><summary>Square deposits</summary>
        {summary.payouts.length ? <ul className={styles.dividedList}>{summary.payouts.map((entry) => <li key={entry.id} className={styles.itemDetail}>
          <div className="line"><span>{dateLabel(easternDate(new Date(entry.created_at)))}</span><strong>{usd(entry.amount_cents)}</strong></div>
          <small>{entry.status.toLowerCase()} · {entry.entries_complete && entry.amount_cents === entry.entry_total ? "Entries match" : "Review entries"}
            {entry.unmatched_entries > 0 && ` · ${entry.unmatched_entries} without a linked sale`}</small>
        </li>)}</ul> : <p>No imported deposits for these dates.</p>}
      </details>}
      {summary.costs && <details className={styles.disclosure}>
        <summary>Production costs</summary>
        {summary.costs.method ? <>
          <dl className={styles.dataList}>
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
      </details>}
      {summary.materials && summary.costs?.method && <RecordedMaterials materials={summary.materials}
        download={() => download(materialCostsCsv(summary.materials!), "materials")} />}
      <details className={styles.disclosure}><summary>Record a cash sale or expense</summary>
        <form className="stack" onSubmit={(event) => void record(event)}>
          <div className="cols">
            <Field label="Type"><select name="category">{manualMoneyCategories.map(([category, label]) => <option key={category} value={category}>{label}</option>)}</select></Field>
            <Field label="Date"><input name="day" type="date" defaultValue={easternDate()} required /></Field>
            <Field label="Amount"><input name="amount" type="number" min="0.01" step="0.01" required /></Field>
            <Field label="Tax included, if known"><input name="tax" type="number" min="0" step="0.01" /></Field>
            <Field label="Description"><input name="memo" maxLength={200} required /></Field>
          </div>
          <div><Button disabled={busy || !client} type="submit">Save entry</Button></div>
        </form>
        {summary.entries.length > 0 && <details><summary>Manual entries</summary><ul>{summary.entries.map((entry) =>
          <li key={entry.id}>{dateLabel(entry.occurred_on)} · {entry.memo} · {usd(entry.cents)}</li>)}</ul></details>}
      </details>
      <div><Button tone="secondary" onClick={() => download(financeCsv(summary), "sales")}>Download CSV</Button></div>
    </div></details>}
  </section>;
}

function MoneyOverview({ summary, period, products }: {
  summary: FinanceSummary; period: { from: string; through: string }; products: ReturnType<typeof salesByProduct>;
}) {
  const groups = salesByCategory(products);
  const ceiling = Math.max(1, ...groups.map(([, cents]) => cents));
  const timeline = summary.activity ? financeTimeline(summary.activity.days, period.from, period.through) : [];
  const peak = Math.max(1, ...timeline.flatMap(({ charged, refunded }) => [charged, refunded]));
  const date = (day: string) => dateLabel(day, { month: "short", day: "numeric" });
  return <div className="money-overview">
    <section className="money-surface stack compact" aria-label="Square sales trend">
      <h2>Square sales trend</h2>
      {summary.activity?.days.length ? <>
        <p className="muted">Customer payments and completed refunds by transaction date.</p>
        <div className="money-chart" aria-hidden="true">
          {timeline.map(({ from, charged, refunded }) => <div key={from} className="money-chart-slot">
            <div className="money-chart-pair" title={date(from) + " · " + usd(charged) + " charged · " + usd(refunded) + " refunded"}>
              <span className="money-charge" style={{ height: charged / peak * 100 + "%" }} />
              <span className="money-refund" style={{ height: refunded / peak * 100 + "%" }} />
            </div>
            <small>{date(from).split(" ")[1]}</small>
          </div>)}
        </div>
        <p className="money-legend"><span><i className="money-charge" />Charged</span><span><i className="money-refund" />Refunded</span></p>
        <details><summary>View exact amounts</summary><dl className={styles.dataList}>
          {timeline.map(({ from, through, charged, refunded }) => <div key={from}>
            <dt>{date(from)}{from !== through && "–" + date(through)}</dt>
            <dd>{usd(charged)} charged · {usd(refunded)} refunded</dd>
          </div>)}
        </dl></details>
      </> : <p className="muted">{summary.activity ? "No recorded Square activity in this period." : "Dated Square activity is unavailable."}</p>}
    </section>
    <section className="money-surface stack compact" aria-label="Product category performance">
      <h2>Product categories</h2>
      {groups.length ? <>
        <p className="muted">Gross item sales from matched Square lines{summary.productSalesTruncated ? " · incomplete" : ""}.</p>
        <ul className="money-category-list">{groups.map(([name, cents]) => <li key={name}>
          <div className="line"><span>{name}</span><strong>{usd(cents)}</strong></div>
          <div className="category-track" aria-hidden="true"><i style={{ width: Math.max(0, cents / ceiling * 100) + "%" }} /></div>
        </li>)}</ul>
      </> : <p className="muted">No matched category sales for these dates.</p>}
    </section>
    {summary.activity && <section className="money-surface money-transactions stack compact" aria-label="Recent Square transactions">
      <h2>Recent Square transactions</h2>
      {summary.activity.recent.length ? <ul className="money-transaction-list">
        {summary.activity.recent.map((entry) => <li key={entry.kind + ":" + entry.id}>
          <time dateTime={entry.at}>{date(easternDate(new Date(entry.at)))}</time>
          <span>{entry.kind === "sale" ? "Payment" : "Refund"}</span>
          <strong>{usd(entry.kind === "refund" ? -entry.cents : entry.cents)}</strong>
        </li>)}
      </ul> : <p className="muted">No recent transactions in this period.</p>}
    </section>}
  </div>;
}

function RecordedMaterials({ materials, download }: { materials: MaterialCosts; download: () => void }) {
  return <details className={styles.disclosure}>
    <summary>Recorded material costs</summary>
    <div><Button tone="secondary" onClick={download}>Download material costs</Button></div>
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
  </details>;
}
