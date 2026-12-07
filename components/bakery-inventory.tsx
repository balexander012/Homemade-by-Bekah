"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { forecastInventory, type InventoryItem, type InventorySnapshot } from "@/lib/bakery-inventory";
import { pickupLabel, productionPlan, type Dashboard } from "@/lib/bakery-orders";
import { dateLabel, type Library } from "@/lib/domain";
import { Button, Field, message } from "./ui";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
function value(fields: FormData, key: string) {
  return String(fields.get(key) ?? "").trim();
}
function optional(fields: FormData, key: string) {
  return value(fields, key) || undefined;
}

export function BakeryInventory({ client, workspace, library, back }: {
  client: SupabaseClient | null; workspace: string; library: Library; back: () => void;
}) {
  const [ledger, setLedger] = useState<InventorySnapshot>();
  const [orders, setOrders] = useState<Dashboard>();
  const [failure, setFailure] = useState("");
  const [forecastFailure, setForecastFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [through, setThrough] = useState("");
  const [legacyKey, setLegacyKey] = useState("");
  const lastRequest = useRef<{ payload: string; id: string } | null>(null);
  const plan = useMemo(() => orders ? productionPlan(orders, library) : null, [orders, library]);
  const forecast = useMemo(() => plan && ledger ? forecastInventory(
    plan.datedDemand.filter((row) => !through || row.day <= through), ledger,
  ) : null, [plan, ledger, through]);

  const get = useCallback(async <T,>(path: string, body?: object): Promise<T> => {
    const session = (await client?.auth.getSession())?.data.session;
    if (!session) throw new Error("Sign in to see stock and grocery requirements.");
    const response = await fetch("/api/bakery/" + path, {
      method: body ? "POST" : "GET", cache: "no-store",
      headers: { Authorization: "Bearer " + session.access_token, "X-Bakery-Workspace": workspace,
        ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Bakery inventory is unavailable.");
    return data as T;
  }, [client, workspace]);

  const load = useCallback(async () => {
    setBusy(true);
    setFailure(""); setForecastFailure("");
    try {
      const [inventory, dashboard] = await Promise.allSettled([
        get<InventorySnapshot>("inventory"), get<{ data: Dashboard }>("dashboard"),
      ]);
      if (inventory.status === "fulfilled") setLedger(inventory.value);
      else setFailure(message(inventory.reason));
      if (dashboard.status === "fulfilled") setOrders(dashboard.value.data);
      else { setOrders(undefined); setForecastFailure("Saved order demand is unavailable."); }
    } finally { setBusy(false); }
  }, [get]);

  useEffect(() => { if (client) void load(); }, [client, load]);

  async function save(body: object) {
    const payload = JSON.stringify(body);
    if (lastRequest.current?.payload !== payload) lastRequest.current = { payload, id: crypto.randomUUID() };
    setBusy(true); setNotice(""); setFailure("");
    try {
      const next = await get<InventorySnapshot>("inventory", { ...body, id: lastRequest.current.id });
      setLedger(next);
      lastRequest.current = null;
      setNotice("Inventory saved.");
      return true;
    } catch (error) { setFailure(message(error)); return false; }
    finally { setBusy(false); }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const linked = legacyKey ? JSON.parse(legacyKey) as [string, string] : null;
    const saved = await save({
      action: "create", kind: value(fields, "kind"), name: linked?.[0] ?? value(fields, "name"),
      unit: linked?.[1] ?? value(fields, "unit"), brand: optional(fields, "brand"), store: optional(fields, "store"),
      packQuantity: optional(fields, "packQuantity") ? Number(value(fields, "packQuantity")) : undefined,
      packLabel: optional(fields, "packLabel"), minimum: Number(value(fields, "minimum")),
      legacyKey: legacyKey || undefined,
    });
    if (saved) { form.reset(); setLegacyKey(""); }
  }

  return <section className="stack" aria-labelledby="bakery-inventory-title">
    <div className="heading"><h1 id="bakery-inventory-title">Inventory and groceries</h1>
      <Button tone="secondary" onClick={back}>Back to Home</Button></div>
    {failure && <p className="notice error" role="alert">{failure}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {client && <div><Button tone="secondary" disabled={busy} onClick={() => void load()}>Refresh inventory and orders</Button></div>}
    {!client && <p>Sign in to manage ingredient and supply counts.</p>}
    {ledger && <>
      <section className="panel stack">
        <h2>Grocery needs</h2>
        {forecastFailure && <p className="notice warning">{forecastFailure}</p>}
        <div className="actions"><Field label="Needed through"><input type="date" value={through} onChange={(event) => setThrough(event.target.value)} /></Field></div>
        {plan && forecast && <>
          {(plan.missing.length > 0 || forecast.missingConversions.length > 0 || forecast.days.some((row) => row.missing === null)) &&
            <div className="notice warning"><strong>Some quantities still need review.</strong>
              <ul>{plan.missing.map((issue) => <li key={issue}>{issue}</li>)}
                {[...new Set(forecast.missingConversions.map((issue) => issue.name + " (" + issue.unit + ")"))].map((issue) =>
                  <li key={issue}>Add an inventory item or approved conversion for {issue}.</li>)}
                {[...new Set(forecast.days.filter((row) => row.missing === null).map((row) => row.item.name))].map((name) =>
                  <li key={name}>Count {name} to calculate its shortage.</li>)}
              </ul>
            </div>}
          {forecast.shopping.length > 0 && <ul>{forecast.shopping.map(({ item, day, amount, packages, estimatedCents }) =>
            <li key={item.id}><strong>{item.name}</strong> · Buy {amount.toSignificantDigits(7).toString()} {item.base_unit} by {dateLabel(day)}
              {packages && ` · ${packages.toString()} packs${item.pack_label ? ` of ${item.pack_label}` : ""}`}
              {item.preferred_store && ` · ${item.preferred_store}`}
              {estimatedCents && ` · Estimate ${usd.format(estimatedCents.toNumber() / 100)}`}
            </li>)}</ul>}
          {!forecast.shopping.length && <p>No calculated shortages for this period.</p>}
          {forecast.days.length > 0 && <details><summary>Demand by date</summary>
            <ul>{forecast.days.map(({ item, day, quantity, sources }) =>
              <li key={day + item.id}>{dateLabel(day)} · {item.name} · {quantity.toSignificantDigits(7).toString()} {item.base_unit} · {sources.join(", ")}</li>)}</ul>
          </details>}
        </>}
      </section>
      <section className="panel stack">
        <h2>Stock counts</h2>
        {!ledger.items.length && <p>Add your first ingredient or packaging supply.</p>}
        {ledger.items.map((item) => <InventoryRow key={item.id + item.revision} item={item} busy={busy} save={save} />)}
      </section>
      <section className="panel stack">
        <h2>Add an ingredient or supply</h2>
        <form onSubmit={(event) => void add(event)} className="stack">
          {ledger.legacy.length > 0 && <Field label="Carry over an existing stock count">
            <select value={legacyKey} onChange={(event) => setLegacyKey(event.target.value)}>
              <option value="">Create a new item</option>
              {ledger.legacy.map((entry) => <option key={entry.key} value={entry.key}>{JSON.parse(entry.key).join(" · ")} · {entry.quantity}</option>)}
            </select>
          </Field>}
          <div className="cols">
            <Field label="Type"><select name="kind"><option value="ingredient">Ingredient</option><option value="packaging">Packaging</option></select></Field>
            {!legacyKey && <><Field label="Name"><input name="name" required maxLength={100} /></Field>
              <Field label="Base unit"><input name="unit" required maxLength={30} placeholder="g, ml or each" /></Field></>}
            <Field label="Minimum stock in base units"><input name="minimum" type="number" min="0" step="any" /></Field>
            <Field label="Preferred brand"><input name="brand" maxLength={100} /></Field>
            <Field label="Preferred store"><input name="store" maxLength={100} /></Field>
            <Field label="Quantity per pack in base units"><input name="packQuantity" type="number" min="0.000001" step="any" /></Field>
            <Field label="Pack label"><input name="packLabel" maxLength={100} placeholder="1 lb bag" /></Field>
          </div>
          <div><Button type="submit" disabled={busy}>Add inventory item</Button></div>
        </form>
      </section>
    </>}
  </section>;
}

function InventoryRow({ item, busy, save }: {
  item: InventoryItem; busy: boolean; save: (data: object) => Promise<boolean>;
}) {
  const [movement, setMovement] = useState("count");
  const quantity = item.quantity === null ? "Not counted" : `${item.quantity} ${item.base_unit} on hand`;
  return <details>
    <summary><strong>{item.name}</strong> · {quantity}{!!item.reserved && ` · ${item.reserved} reserved`}</summary>
    <p>{item.last_counted_at ? `Counted ${pickupLabel(item.last_counted_at)}` : "No confirmed count date recorded."}
      {item.last_movement_at && ` · Last movement ${pickupLabel(item.last_movement_at)}`}</p>
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      void save({ action: "movement", item: item.id, revision: item.revision, kind: movement,
        quantity: Number(value(fields, "quantity")), costCents: optional(fields, "cost") ? Math.round(Number(value(fields, "cost")) * 100) : undefined,
        supplier: optional(fields, "supplier"), expiresOn: optional(fields, "expiresOn"), note: optional(fields, "note"),
      }).then((saved) => { if (saved) form.reset(); });
    }}>
      <div className="cols">
        <Field label={`Change for ${item.name}`}><select value={movement} onChange={(event) => setMovement(event.target.value)}>
          <option value="count">Count physical stock</option>
          {item.quantity !== null && <><option value="receive">Receive purchase</option><option value="waste">Record waste</option>
            <option value="expired">Remove expired stock</option><option value="return">Return to supplier</option></>}
        </select></Field>
        <Field label={`Quantity in ${item.base_unit}`}><input name="quantity" type="number" min="0" step="any" required /></Field>
        {movement === "receive" && <>
          <Field label="Total paid"><input name="cost" type="number" min="0" step="0.01" /></Field>
          <Field label="Supplier or store"><input name="supplier" maxLength={100}/></Field>
          <Field label="Expiration date"><input name="expiresOn" type="date" /></Field>
        </>}
        <Field label="Notes"><input name="note" maxLength={500} /></Field>
      </div>
      <div><Button type="submit" disabled={busy}>Save stock movement</Button></div>
    </form>
    <details><summary>Add an approved unit conversion</summary>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        void save({ action: "conversion", item: item.id, name: value(fields, "name"), unit: value(fields, "unit"),
          factor: Number(value(fields, "factor")) }).then((saved) => { if (saved) form.reset(); });
      }}>
        <div className="cols">
          <Field label="Ingredient or supply name in recipes"><input name="name" defaultValue={item.name} maxLength={100} required /></Field>
          <Field label="Recipe unit"><input name="unit" maxLength={30} required /></Field>
          <Field label={`${item.base_unit} per recipe unit`}><input name="factor" type="number" min="0.00000001" step="any" required /></Field>
        </div>
        <div><Button type="submit" disabled={busy}>Save conversion</Button></div>
      </form>
    </details>
  </details>;
}
