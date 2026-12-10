"use client";

import Decimal from "decimal.js";
import { Check, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { bakeryRequest } from "@/lib/bakery-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { forecastInventory, type InventoryItem, type InventorySnapshot, type ShoppingItem } from "@/lib/bakery-inventory";
import { pickupLabel, productionPlan } from "@/lib/bakery-orders";
import { dateLabel, easternDate, type Library } from "@/lib/domain";
import { designStock, kitchenPreview } from "@/lib/design-preview";
import { itemKey, type CostReport } from "@/lib/notebook-costs";
import { PurchaseForm, type PurchaseDefaults } from "./notebook/purchase-form";
import { Checkbox, Chip, PageHeader, PageSkeleton, Pill, StatusDot } from "./notebook/primitives";
import { Button, Field, message } from "./ui";
import styles from "./bakery-operations.module.css";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
function value(fields: FormData, key: string) {
  return String(fields.get(key) ?? "").trim();
}
function optional(fields: FormData, key: string) {
  return value(fields, key) || undefined;
}

export function BakeryInventory({ client, workspace, library, back, initialSection = "shopping" }: {
  client: SupabaseClient | null; workspace: string; library: Library; back: () => void; initialSection?: "shopping" | "stock";
}) {
  const preview = !client && kitchenPreview;
  const [ledger, setLedger] = useState<InventorySnapshot | undefined>(() => preview ? designStock(easternDate()) : undefined);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [through, setThrough] = useState("");
  const [section, setSection] = useState(initialSection);
  const [stockFilter, setStockFilter] = useState("All");
  const [receipt, setReceipt] = useState<PurchaseDefaults>();
  const [counting, setCounting] = useState<number | null>(null);
  const [stockQuery, setStockQuery] = useState("");
  const [legacyKey, setLegacyKey] = useState("");
  const lastRequest = useRef<{ payload: string; id: string } | null>(null);
  const plan = useMemo(() => ledger?.demand ? productionPlan(ledger.demand, library) : null, [ledger?.demand, library]);
  const forecast = useMemo(() => plan && ledger ? forecastInventory(
    plan.datedDemand.filter((row) => !through || row.day <= through), ledger, {
      incoming: (ledger.shopping ?? []).flatMap((row) => row.state === "purchased" && row.quantity && row.item_id && row.expected_on
        ? [{ itemId: row.item_id, day: row.expected_on, quantity: new Decimal(row.quantity) }] : []),
      otherCommitments: plan.otherCommitments,
    },
  ) : null, [plan, ledger, through]);

  const incompleteForecast = Boolean(plan && forecast && (plan.missing.length || forecast.missingConversions.length ||
    forecast.days.some(({ missing }) => missing === null)));
  const shoppingEstimates = forecast?.shopping.filter(({ estimatedCents }) => estimatedCents !== null) ?? [];
  const shoppingTotal = shoppingEstimates.reduce((total, row) => total + (row.estimatedCents?.toNumber() ?? 0), 0);
  const allShortagesPriced = !incompleteForecast && shoppingEstimates.length === forecast?.shopping.length;
  const demandByItem = new Map<string, Decimal>();
  for (const row of forecast?.days ?? []) demandByItem.set(row.item.id, (demandByItem.get(row.item.id) ?? new Decimal(0)).plus(row.quantity));
  const lowStock = (item: InventoryItem) => item.quantity != null && new Decimal(item.quantity).minus(item.reserved)
    .lt(Decimal.max(item.minimum_quantity, demandByItem.get(item.id) ?? 0));
  const stockItems = ledger?.items.filter((item) => item.name.toLowerCase().includes(stockQuery.trim().toLowerCase()) &&
    (stockFilter === "All" || (stockFilter === "Low" ? lowStock(item) : item.quantity === null)));
  const countItem = counting === null ? undefined : ledger?.items[counting];

  useEffect(() => setSection(initialSection), [initialSection]);

  const get = useCallback(<T,>(path: string, body?: object) =>
    bakeryRequest<T>(client, workspace, path, body), [client, workspace]);

  const load = useCallback(async () => {
    setBusy(true);
    setFailure("");
    try {
      setLedger(await get<InventorySnapshot>("inventory"));
    } catch (error) {
      setFailure(message(error));
    } finally { setBusy(false); }
  }, [get]);

  useEffect(() => { if (client) void load(); }, [client, load]);

  async function save(body: object, existingId?: string) {
    if (!client) return false;
    const payload = JSON.stringify(body);
    if (lastRequest.current?.payload !== payload) lastRequest.current = { payload, id: existingId ?? crypto.randomUUID() };
    setBusy(true); setNotice(""); setFailure("");
    try {
      const next = await get<InventorySnapshot>("inventory", { ...body, id: lastRequest.current.id });
      setLedger(next);
      lastRequest.current = null;
      setNotice("state" in body && body.state === "purchased" ? "Purchase marked. Receive it to update stock." :
        "state" in body && body.state === "received" ? "Purchase received into stock." : "Inventory saved.");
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

  const shoppingList = ledger?.shopping && <ShoppingList rows={ledger.shopping} items={ledger.items} busy={busy} save={save}
    record={client ? (row, item) => {
      const count = row.quantity ?? undefined;
      const price = count && item.last_purchase?.costCents != null && item.last_purchase.quantity > 0
        ? new Decimal(item.last_purchase.costCents).mul(count).div(item.last_purchase.quantity).div(100).toDecimalPlaces(2).toNumber() : undefined;
      setReceipt({ item: item.name, quantity: count, unit: item.base_unit, store: row.store ?? undefined, total: price, shoppingId: row.id });
    } : undefined}
    copied={(result) => result ? setNotice("Shopping list copied.") : setFailure("The shopping list could not be copied.")} />;
  const plannedPurchases = ledger?.shopping?.filter((row) => row.state === "planned").length;
  const shoppingInProgress = ledger?.shopping?.some((row) => row.state === "planned" || row.state === "purchased");

  return <section className={`stack ${styles.operationalPage}`} aria-labelledby="bakery-inventory-title">
    <PageHeader title={<span id="bakery-inventory-title">{section === "shopping" ? "Shopping" : "Inventory"}</span>}
      eyebrow={section === "shopping" ? forecast?.shopping[0] && "Shop by " + dateLabel(forecast.shopping[0].day, { weekday: "long" }) : "Ingredients and packaging"}
      action={section === "shopping" ? <Pill disabled={!client || busy} onClick={() => setReceipt({})}>Record purchase</Pill>
        : ledger?.items.length ? <Pill disabled={!client || busy} onClick={() => setCounting(0)}>Count stock</Pill> : undefined} />
    {receipt && <PurchaseForm client={client} workspace={workspace} choices={[...new Set(ledger?.items.map(({ name }) => name) ?? [])]}
      defaults={receipt} close={() => setReceipt(undefined)} saved={(notice) => {
        setReceipt(undefined); setNotice(notice); void load();
      }} /> }
    {failure && <p className="notice error" role="alert">{failure}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {(client || preview) && <div className="actions" aria-label="Inventory and shopping">
      <Button tone={section === "shopping" ? "secondary" : "ghost"} aria-pressed={section === "shopping"} onClick={() => setSection("shopping")}>Shopping</Button>
      <Button tone={section === "stock" ? "secondary" : "ghost"} aria-pressed={section === "stock"} onClick={() => setSection("stock")}>Stock counts</Button>
      {client && <Button tone="ghost" disabled={busy} aria-label="Refresh inventory and orders" onClick={() => void load()}><RefreshCw size={18} aria-hidden="true" /> Refresh</Button>}
    </div>}
    {preview && <p className="muted">Fictional counts for preview.</p>}
    {!client && !preview && <p>Sign in to manage ingredient and supply counts.</p>}
    {busy && !ledger && <PageSkeleton label="Loading stock and orders" />}
    {ledger && section === "shopping" && <>
      {plannedPurchases !== undefined && <p className="muted">{plannedPurchases} to buy{shoppingEstimates.length ? " · about " + usd.format(shoppingTotal / 100) : ""}</p>}
      {shoppingInProgress && shoppingList}
      <section className="stack">
        <h2>Grocery needs</h2>
        <div className="actions"><Field label="Needed through"><input type="date" value={through} onChange={(event) => setThrough(event.target.value)} /></Field></div>
        {plan && forecast && <>
          {incompleteForecast &&
            <details className="notice warning"><summary>Grocery needs are incomplete</summary>
              <ul>{plan.missing.map((issue) => <li key={issue}>{issue}</li>)}
                {[...new Set(forecast.missingConversions.map((issue) => issue.name + " (" + issue.unit + ")"))].map((issue) =>
                  <li key={issue}>Add an inventory item or approved conversion for {issue}.</li>)}
                {[...new Set(forecast.days.filter((row) => row.missing === null).map((row) => row.item.name))].map((name) =>
                  <li key={name}>Count {name} to calculate its shortage.</li>)}
              </ul>
            </details>}
          {shoppingEstimates.length > 0 && <p>{allShortagesPriced ? "Estimated purchase total" : "Estimated cost of priced items"} {usd.format(shoppingTotal / 100)}.</p>}
          {forecast.shopping.length > 0 && <GroceryNeeds forecast={forecast} busy={busy} save={ledger.shopping ? save : undefined} />}
          {!forecast.shopping.length && !incompleteForecast && <p>No shortages for this period.</p>}
          {forecast.days.length > 0 && <details className={styles.disclosure}><summary>Demand by date</summary>
            <ul>{forecast.days.map(({ item, day, quantity, sources, missing }) =>
              <li key={day + item.id}>{dateLabel(day)} · {item.name} · Need {quantity.toSignificantDigits(7).toString()} {item.base_unit}
                {missing === null ? " · Stock count needed" : missing.gt(0) ? ` · Short ${missing.toSignificantDigits(7).toString()} ${item.base_unit}` : ""}
                {sources.length > 0 && ` · ${sources.join(", ")}`}</li>)}</ul>
          </details>}
        </>}
      </section>
      {!shoppingInProgress && shoppingList}
    </>}
    {ledger && section === "stock" && <>
      {countItem && counting !== null && <div className="nb-sheet-backdrop"><form key={countItem.id} className="nb-sheet stack" role="dialog" aria-label="Count stock" aria-modal="true" onSubmit={async (event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        if (await save({ action: "movement", item: countItem.id, revision: countItem.revision, kind: "count", quantity: Number(value(fields, "count")) }))
          setCounting(counting + 1 < ledger.items.length ? counting + 1 : null);
      }}>
        <p className="nb-eyebrow">{counting + 1} of {ledger.items.length}</p><h2>{countItem.name}</h2>
        <Field label={`Physical count in ${countItem.base_unit}`}><input name="count" autoFocus inputMode="decimal" type="number" min="0" step="any" required defaultValue={countItem.quantity ?? undefined} /></Field>
        {failure && <p role="alert">{failure}</p>}
        <div className="actions"><Pill type="submit" disabled={busy}>{counting + 1 < ledger.items.length ? "Next" : "Save and finish"}</Pill>
          <Pill tone="secondary" onClick={() => setCounting(null)}>Close</Pill></div>
      </form></div>}
      <section className="stack" aria-label="Stock counts">
        <div className="actions" aria-label="Stock filters">{["All", "Low", "Count needed"].map((filter) =>
          <Chip key={filter} selected={stockFilter === filter} onClick={() => setStockFilter(filter)}>{filter}</Chip>)}</div>
        <Field label="Find stock"><input type="search" value={stockQuery} onChange={(event) => setStockQuery(event.target.value)} /></Field>
        {!ledger.items.length && <p>Add your first ingredient or packaging supply.</p>}
        {ledger.items.length > 0 && stockItems?.length === 0 && <p>No stock matches this search.</p>}
        {Boolean(stockItems?.length) && <div className="nb-stock-columns nb-stock-header" aria-hidden="true"><span>Ingredient</span><span>Have</span><span>Needed</span><span>Status</span></div>}
        {stockItems?.map((item) => <InventoryRow key={item.id + item.revision} item={item} busy={busy || preview} save={save}
          costDetails={client ? <StockCostDetails client={client} workspace={workspace} item={item} library={library}
            linkedNames={ledger.conversions.filter(({ item_id }) => item_id === item.id).map(({ name }) => name)} /> : undefined}
          needed={demandByItem.get(item.id)} low={lowStock(item)} />)}
      </section>
      <details className={styles.disclosure}>
        <summary>Add an ingredient or supply</summary>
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
      </details>
    </>}
  </section>;
}

function amountLabel(value: Decimal.Value, unit: string) {
  return `${new Decimal(value).toSignificantDigits(7)} ${unit}`;
}

function GroceryNeeds({ forecast, busy, save }: {
  forecast: ReturnType<typeof forecastInventory>; busy: boolean; save?: (data: object) => Promise<boolean>;
}) {
  const totalNeeds = new Map<string, Decimal>();
  for (const { item, quantity } of forecast.days) {
    totalNeeds.set(item.id, (totalNeeds.get(item.id) ?? new Decimal(0)).add(quantity));
  }
  const grouped = new Map<string, typeof forecast.shopping>();
  for (const row of forecast.shopping) {
    const store = row.item.preferred_store ?? "Any store";
    if (!grouped.has(store)) grouped.set(store, []);
    grouped.get(store)!.push(row);
  }
  return <div className="stack">
    {[...grouped].map(([store, rows]) => <section className="stack compact" key={store}>
      <h3>{store}</h3>
      <ul className={styles.dividedList}>{rows.map(({ item, day, amount, packages, estimatedCents }) => {
        const purchaseNote = [item.preferred_brand, estimatedCents == null ? null : `Est. ${usd.format(estimatedCents.toNumber() / 100)}`].filter(Boolean).join(" · ");
        return <li key={item.id} className={styles.itemDetail}>
          <div className="line"><strong>{item.name}</strong><time dateTime={day} className="muted">By {dateLabel(day, { weekday: "short", month: "short", day: "numeric" })}</time></div>
          <dl className={styles.inlineMetrics}>
            <div><dt>Need</dt><dd>{amountLabel(totalNeeds.get(item.id) ?? amount, item.base_unit)}</dd></div>
            <div><dt>Have</dt><dd>{item.quantity === null ? "Not counted" : amountLabel(item.quantity, item.base_unit)}</dd></div>
            {item.reserved > 0 && <div><dt>Reserved</dt><dd>{amountLabel(item.reserved, item.base_unit)}</dd></div>}
            <div><dt>Buy</dt><dd>{amountLabel(amount, item.base_unit)}</dd></div>
          </dl>
          {packages && <small>Buy {packages.toString()} {packages.eq(1) ? "pack" : "packs"}{item.pack_label ? ` of ${item.pack_label}` : ""}</small>}
          {purchaseNote && <small className="muted">{purchaseNote}</small>}
          {save && <div><Button tone="secondary" disabled={busy} onClick={() => void save({
            action: "shopping_add", item: item.id, neededOn: day, label: item.name, store: item.preferred_store ?? undefined,
            quantity: packages && item.pack_base_quantity ? packages.mul(item.pack_base_quantity).toNumber() : amount.toNumber(),
            packs: packages?.toNumber(), estimateCents: estimatedCents?.toNumber(), suggested: true,
          })}>Add {item.name} to shopping list</Button></div>}
        </li>;
      })}</ul>
    </section>)}
  </div>;
}

function StockCostDetails({ client, workspace, item, library, linkedNames }: {
  client: SupabaseClient; workspace: string; item: InventoryItem; library: Library; linkedNames: string[];
}) {
  const [costs, setCosts] = useState<CostReport>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void bakeryRequest<CostReport>(client,workspace,"costs",undefined,controller.signal).then(setCosts)
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, [client,workspace,item.revision]);
  const entry = costs?.ingredients.find(({ id }) => id === item.id);
  const names = new Set([item.name,...linkedNames,...(entry?.aliases ?? [])].map(itemKey));
  const recipes = [...new Set(library.versions.filter((version) => library.approvals[version.recipe_id] === version.id &&
    version.document.ingredients.some(({ name }) => names.has(itemKey(name)))).map(({ document }) => document.name))];
  const price = (amount: string | null | undefined) => amount == null ? "Not recorded" :
    new Intl.NumberFormat("en-US",{ style:"currency",currency:"USD",maximumFractionDigits:6 }).format(Number(amount)) + "/" + item.base_unit;
  const purchases = costs?.purchases.filter(({ item_id }) => item_id === item.id).slice(0,6);
  return <div className="stack compact nb-stock-cost">
    {!costs && !unavailable && <PageSkeleton label="Loading ingredient costs" />}
    {unavailable && <p className="muted">Purchase costs are available to bakery finance owners.</p>}
    {entry && <dl className={styles.inlineMetrics}><div><dt>Average cost</dt><dd>{price(entry.average)}</dd></div>
      <div><dt>Latest price</dt><dd>{price(entry.latest)}</dd></div></dl>}
    {Boolean(purchases?.length) && <details><summary>Recent purchases</summary><ul>{purchases?.map((purchase) =>
      <li key={purchase.id}>{dateLabel(purchase.purchased_on)} · {purchase.pack_quantity} {purchase.pack_unit}
        {purchase.total_cents != null && " · " + usd.format(purchase.total_cents / 100)}{purchase.store && " · " + purchase.store}</li>)}</ul></details>}
    {recipes.length > 0 && <details><summary>Used in {recipes.length} approved {recipes.length === 1 ? "recipe" : "recipes"}</summary>
      <ul>{recipes.map((name) => <li key={name}>{name}</li>)}</ul></details>}
  </div>;
}

function InventoryRow({ item, busy, save, needed, low, costDetails }: {
  costDetails?: ReactNode;
  needed?: Decimal; low: boolean; item: InventoryItem; busy: boolean; save: (data: object) => Promise<boolean>;
}) {
  const [movement, setMovement] = useState("count");
  const [expanded, setExpanded] = useState(false);
  const available = item.quantity == null ? null : Math.max(0, item.quantity - item.reserved);
  return <details className="nb-stock-details" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary className="nb-stock-columns">
      <strong title={item.name}>{item.name}</strong>
      <span>{available == null ? "—" : amountLabel(available, item.base_unit)}</span>
      <span>{needed ? amountLabel(needed, item.base_unit) : "—"}</span>
      <StatusDot tone={available == null ? "muted" : low ? "warn" : "ready"}>{available == null ? "Count" : low ? "Low" : "Good"}</StatusDot>
    </summary>
    {expanded && costDetails}
    <form className={`actions ${styles.quickCount}`} onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void save({ action: "movement", item: item.id, revision: item.revision, kind: "count", quantity: Number(value(fields, "count")) });
    }}>
      <Field label={`Physical count in ${item.base_unit}`}><input name="count" type="number" inputMode="decimal" min="0" step="any" defaultValue={item.quantity ?? undefined} required /></Field>
      <Button type="submit" tone="secondary" disabled={busy}>Save count</Button>
    </form>
    <details className={styles.disclosure}><summary>Stock details</summary>
    <p>{item.quantity != null && <strong>{amountLabel(item.quantity, item.base_unit)} on hand · </strong>}{item.last_counted_at ? `Counted ${pickupLabel(item.last_counted_at)}` : "No confirmed count date recorded."}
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
    </details>
  </details>;
}

function ShoppingList({ rows, items, busy, save, copied, record }: {
  record?: (row: ShoppingItem, item: InventoryItem) => void;
  rows: ShoppingItem[]; items: InventoryItem[]; busy: boolean;
  save: (data: object, existingId?: string) => Promise<boolean>; copied: (success: boolean) => void;
}) {
  const stores = new Map<string, ShoppingItem[]>();
  for (const row of rows) {
    const store = row.store ?? "No store selected";
    stores.set(store, [...(stores.get(store) ?? []), row]);
  }
  return <section className="stack">
    <div className={`heading ${styles.operationHeading}`}><h2>Shopping list</h2>
      {rows.some((row) => row.state === "planned") && <Button tone="secondary" onClick={() => {
        const text = [...stores].map(([store, entries]) => [store, ...entries.filter((row) => row.state === "planned")
          .map((row) => [row.label, row.pack_count ? row.pack_count + " packs" : undefined, row.note].filter(Boolean).join(" · "))].join("\n")).join("\n\n");
        void navigator.clipboard.writeText(text).then(() => copied(true)).catch(() => copied(false));
      }}>Copy shopping list</Button>}</div>
    {!rows.length && <p>No saved shopping items.</p>}
    {[...stores].map(([store, entries]) => <section className="stack" key={store}>
      <h3>{store}</h3>
      {entries.map((row) => {
        const stock = items.find((item) => item.id === row.item_id);
        return <article className={`stack compact ${styles.listLine}`} key={row.id}>
          <div className="line">
            {record && stock && <Checkbox label={`Add ${row.label} to inventory`} checked={row.state === "received"} disabled={busy || row.state === "received"}
              onChange={() => record(row,stock)} />}
            <div className="stack compact"><strong>{row.label}</strong><small className="muted">
              {row.state === "planned" ? "To buy" : row.state === "purchased" && stock ? "Purchased · awaiting receipt" : row.state === "purchased" ? "Purchased" : "Received"}
              {row.quantity != null && stock && ` · ${amountLabel(row.quantity, stock.base_unit)}`}
            </small></div>
            {row.state === "planned" && (row.quantity != null || !stock) && <Button tone="secondary" disabled={busy}
              aria-label={`Mark ${row.label} purchased`} onClick={() => void save({
                action: "shopping_step", revision: row.revision, state: "purchased", expectedOn: easternDate(),
              }, row.id)}><Check size={18} aria-hidden="true" /> Mark purchased</Button>}
          </div>
          <details key={row.id + row.revision}><summary>{row.state === "planned" ? "Purchase details" : row.state === "purchased" && stock ? "Receive into stock" : "Details"}</summary>
          <p>Needed {dateLabel(row.needed_on)}{row.pack_count && ` · ${row.pack_count} packs`}
            {row.estimate_cents != null && ` · Estimated ${usd.format(row.estimate_cents / 100)}`}
            {row.expected_on && row.state === "purchased" && ` · Expected ${dateLabel(row.expected_on)}`}</p>
          {row.state === "planned" && <form className="stack" onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            void save({ action: "shopping_step", revision: row.revision, state: "purchased", expectedOn: value(fields, "expectedOn"),
              bought: optional(fields, "bought") ? Number(value(fields, "bought")) : undefined,
              costCents: optional(fields, "cost") ? Math.round(Number(value(fields, "cost")) * 100) : undefined,
              note: optional(fields, "note"),
            }, row.id);
          }}>
            <div className="cols">
              <Field label="Expected on"><input name="expectedOn" type="date" defaultValue={row.needed_on} required /></Field>
              {stock && <Field label={`Quantity purchased in ${stock.base_unit}`}><input name="bought" type="number" min="0.000001"
                step="any" defaultValue={row.quantity ?? undefined} /></Field>}
              <Field label="Total paid"><input name="cost" type="number" min="0" step="0.01" /></Field>
              <Field label="Store or purchase note"><input name="note" defaultValue={row.note ?? undefined} maxLength={500} /></Field>
            </div>
            <div className="actions"><Button type="submit" disabled={busy}>Mark purchased</Button><Button tone="secondary" disabled={busy}
              onClick={() => void save({ action: "shopping_step", revision: row.revision, state: "canceled" }, row.id)}>Remove item</Button></div>
          </form>}
          {row.state === "purchased" && stock && <form className="stack" onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            void save({ action: "shopping_step", revision: row.revision, state: "received", received: Number(value(fields, "received")),
              costCents: optional(fields, "cost") ? Math.round(Number(value(fields, "cost")) * 100) : undefined,
              receipt: optional(fields, "receipt"),
            }, row.id);
          }}>
            <div className="cols">
              <Field label={`Quantity received in ${stock.base_unit}`}><input type="number" name="received" step="any"
                min="0.000001" defaultValue={row.quantity ?? undefined} required /></Field>
              <Field label="Total paid"><input type="number" name="cost" min="0" step="0.01"
                defaultValue={row.cost_cents == null ? undefined : (row.cost_cents / 100).toFixed(2)} /></Field>
              <Field label="Receipt reference"><input name="receipt" maxLength={100} /></Field>
            </div>
            <div><Button disabled={busy} type="submit">Receive into stock</Button></div>
          </form>}
          {row.state === "purchased" && !stock && <p>Personal shopping entry.</p>}
          </details>
        </article>;
      })}
    </section>)}
    <details><summary>Add a shopping item</summary>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        void save({ action: "shopping_add", label: value(fields, "name"), item: optional(fields, "item"),
          neededOn: value(fields, "day"), store: optional(fields, "store"), note: optional(fields, "note"),
        }).then((saved) => { if (saved) form.reset(); });
      }}>
        <div className="cols">
          <Field label="Shopping item"><input name="name" required maxLength={100} /></Field>
          <Field label="Linked stock item"><select name="item"><option value="">Personal or unlinked purchase</option>
            {items.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.base_unit})</option>)}</select></Field>
          <Field label="Needed on"><input name="day" type="date" defaultValue={easternDate()} required /></Field>
          <Field label="Store"><input name="store" maxLength={100} /></Field>
          <Field label="Shopping note"><input name="note" maxLength={500} /></Field>
        </div>
        <div><Button type="submit" disabled={busy}>Add shopping item</Button></div>
      </form>
    </details>
  </section>;
}
