"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { bakeryRequest } from "@/lib/bakery-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { closedAvailability, completeCookieMapping, pickupLabel, productionPlan, remaining, testedProductionRecipe, type CheckoutCatalogItem, type Dashboard, type DashboardAction, type Order, type PackagingSupply, type PickupLine, type PublicAvailability, type SandboxPickup, type ScheduledWindowEmail, type SquareSyncStatus } from "@/lib/bakery-orders";
import { dateLabel, type Library } from "@/lib/domain";
import { BakeryAlerts } from "./bakery-alerts";
import { BakeryControls } from "./bakery-controls";
import { Button, Field, message } from "./ui";

type DashboardResult = { data: Dashboard; availability: PublicAvailability; sandboxPickups?: SandboxPickup[] | null; canSyncSquare?: boolean; canReuseMappings?: boolean; canRecordPacking?: boolean; checkoutCatalog?: CheckoutCatalogItem[] | null; canScheduleSms?: boolean; scheduledEmail?: ScheduledWindowEmail[] | null; squareSync?: SquareSyncStatus | null };
const sampleOrders: Dashboard = {
  windows: [], stock: [], orders: [
    { id: "00000000-0000-4000-8000-000000000001", buyer: "Sample buyer", pickup_at: "2026-12-12T15:00:00Z",
      status: "paid", picked_up_at: null, test: false, total: 2400, refund: 0, refund_reviewed: 0, cancelled_lines: {},
      items: [{ id: "sample-cookies", label: "Chocolate chip cookie box", quantity: 2, mapping: null }],
      packing: { state: "ready", token: "00000000000000000000000000000000", issues: [],
        supplies: [{ id: "00000000-0000-4000-8000-000000000002", name: "Six-cookie carton", unit: "each", expected: 2 }] } },
  ],
};

export function BakeryToday({ client, workspace, library, showRecipe, startBake, openOrders, openInventory, openFinance, openProduction }: {
  client: SupabaseClient | null; workspace: string; library: Library; showRecipe: (id: string) => void;
  startBake: (version: string, target: number) => void; openOrders?: () => void; openInventory?: () => void; openFinance?: () => void;
  openProduction?: () => void;
}) {
  const demo = client === null && process.env.NEXT_PUBLIC_BAKERY_DASHBOARD_DEMO === "1";
  const enabled = demo || (client !== null && process.env.NEXT_PUBLIC_BAKERY_DASHBOARD === "1");
  const [result, setResult] = useState<DashboardResult | null>(demo ? { data: sampleOrders, availability: closedAvailability } : null);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingRequest = useRef(false);
  const [requestedOrder, setRequestedOrder] = useState<string | null>(null);
  const plan = useMemo(() => result ? productionPlan(result.data, library) : null, [result, library]);
  const trackingProduction = Boolean(result?.data.batchCommitments);

  const request = useCallback((update?: DashboardAction) =>
    bakeryRequest<DashboardResult>(client, workspace, "dashboard", update), [client, workspace]);

  const refresh = useCallback(async () => {
    if (pendingRequest.current) return;
    pendingRequest.current = true;
    setBusy(true);
    try {
      const current = await request();
      setResult(current);
      setFailure("");
      if (current.canSyncSquare) {
        try { setResult(await request({ action: "sync_square_pickups", automatic: true })); }
        catch (error) { setFailure(`Square refresh failed. Showing saved orders. ${message(error)}`); }
      }
    } catch (error) { setResult(null); setFailure(message(error)); }
    finally { pendingRequest.current = false; setBusy(false); }
  }, [request]);

  useEffect(() => {
    if (!enabled) return;
    setRequestedOrder(new URLSearchParams(window.location.search).get("order"));
    if (demo) return;
    void refresh();
    const refreshOnReturn = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => document.removeEventListener("visibilitychange", refreshOnReturn);
  }, [demo, enabled, refresh]);
  useEffect(() => {
    if (result && requestedOrder) document.getElementById(`order-${requestedOrder}`)?.scrollIntoView({ block: "center" });
  }, [result, requestedOrder]);

  async function save(action: DashboardAction) {
    if (pendingRequest.current) return false;
    pendingRequest.current = true;
    setBusy(true); setFailure(""); setNotice("");
    try {
      if (demo && result && (action.action === "pickup" || action.action === "record_packing")) {
        setResult({ ...result, data: { ...result.data, orders: result.data.orders.map((item) =>
          item.id !== action.orderId ? item : action.action === "pickup" ? { ...item, picked_up_at: new Date().toISOString() } :
            { ...item, packing: { state: "packed", packedAt: new Date().toISOString(), costCents: null, supplies: [] } }) } });
      } else {
        const next = await request(action);
        setResult(next);
        if (action.action === "schedule_window_sms") setNotice("Text announcement scheduled for confirmed subscribers.");
        else if (action.action === "schedule_window_email") setNotice("Email announcement scheduled.");
        else if ("windowId" in action) {
          const window = next.data.windows.find((item) => item.id === action.windowId);
          const verified = next.availability.id === action.windowId ? " Verified in the availability feed." : "";
          if (action.action === "availability") {
            const variant = window?.variants.find((item) => item.id === action.variantId);
            setNotice(`${variant?.label ?? "Item"} ${action.soldOut ? "marked sold out" : "reopened"} for ${window?.label ?? "this window"}.${verified}`);
          } else setNotice(`${window?.label ?? "Ordering window"} saved.${verified}`);
        } else if (action.action === "record_packing") setNotice("Packaging recorded and stock updated.");
        else if (action.action === "retry_square_record") setNotice("Retry requested. Check Square sync issues for the result.");
        else if (action.action === "sync_square_pickups") setNotice(next.squareSync?.issues.length
          ? "Square sync finished. Some records still need review." : "Square orders checked.");
        else setNotice("Saved.");
      }
      return true;
    } catch (error) { setFailure(message(error)); return false; }
    finally { pendingRequest.current = false; setBusy(false); }
  }

  if (!enabled) return null;
  return <section className="stack bakery-today" aria-labelledby="bakery-today-title">
    <div className="heading"><h2 id="bakery-today-title">Bakery orders</h2>
      <div className="actions">{openFinance && <Button tone="secondary" onClick={openFinance}>Sales and costs</Button>}{openOrders && <Button tone="secondary" onClick={openOrders}>View orders</Button>}
      {client && <Button tone="secondary" disabled={busy} onClick={() => {
        if (result?.canSyncSquare) void save({ action: "sync_square_pickups" });
        else void refresh();
      }}>{result?.canSyncSquare ? "Sync Square orders" : "Refresh orders"}</Button>}</div>
    </div>
    {demo && <p className="notice">Practice orders only.</p>}
    {failure && <p role="alert" className="notice error">{failure}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {!result && !failure && <p role="status">Checking orders…</p>}
    {result?.squareSync && <SquareSync status={result.squareSync} busy={busy} save={save} />}
    {result?.sandboxPickups && <section className="panel stack">
      <div className="line"><h3>Square Sandbox pickups</h3>
        <Button tone="secondary" disabled={busy} onClick={() => void save({ action: "sync_sandbox_pickups" })}>Sync Sandbox pickups</Button>
      </div>
      {result.sandboxPickups.length ? <ul>{result.sandboxPickups.map((order) =>
        <li key={order.id}><strong>{pickupLabel(order.pickup_at)}</strong> · {order.cancelled_at ? "Test pickup canceled" : order.picked_up_at ? "Test pickup completed" : order.status === "refunded" ? "Test refund" : "Test payment"}
          <ul>{order.items.map((item) => <li key={item.id}>{item.quantity} × {item.label}</li>)}</ul>
        </li>)}</ul> : <p>No reconciled test orders yet.</p>}
    </section>}
    {result && plan && <>
      <div className="cols">
        <section className="panel stack">
          <div className="line"><h3>What to bake</h3>
            {trackingProduction && openProduction && <Button tone="secondary" onClick={openProduction}>Open production plan</Button>}</div>
          {!plan.groups.length && <p>No open confirmed orders.</p>}
          {plan.groups.length > 0 && <ul>{plan.groups.map((row) =>
            <li key={JSON.stringify(row)}><strong>{row.quantity} × {row.label}</strong> · {dateLabel(row.day)}</li>)}</ul>}
          {plan.bakes.map((row) => <div className="stack" key={row.day + row.versionId}>
            <strong>{row.name} · {row.target} {row.unit} · {dateLabel(row.day)}</strong>
            {trackingProduction && <small>{[
              row.complete > 0 && `${row.complete} baked`,
              row.active > 0 && `${row.active} in progress`,
              row.planned > 0 && `${row.planned} planned`,
              row.unplanned > 0 && `${row.unplanned} to plan`,
              row.review && "Review batch changes",
            ].filter(Boolean).join(" · ")}</small>}
            <div className="actions"><Button tone="secondary" onClick={() => showRecipe(row.versionId)}>Recipe</Button>
              {!trackingProduction && <Button disabled={row.target > 100000} onClick={() => startBake(row.versionId, row.target)}>Start baking</Button>}</div>
          </div>)}
          {plan.missing.length > 0 && <div><details><summary>Production checks ({plan.missing.length})</summary><ul>{plan.missing.map((issue) => <li key={issue}>{issue}</li>)}</ul></details></div>}
        </section>
        <section className="panel stack">
          <h3>Pickup schedule</h3>
          {!plan.orders.length && <p>No pickups waiting.</p>}
          {plan.orders.map((order) => <article className="stack" key={order.id} id={`order-${order.id}`}>
            <strong>{pickupLabel(order.pickup_at)} · {order.buyer}</strong>
            {order.status === "refunded" && <small>Refunded · fulfillment confirmed</small>}
            <ul>{order.items.filter((item) => remaining(order, item) > 0).map((item) =>
              <li key={item.id}>{remaining(order, item)} × {item.label}
                {!demo && (!item.mapping || !completeCookieMapping(item)) && <PickupRecipeForm library={library} orderId={order.id} item={item} save={save} busy={busy} canReuse={Boolean(result.canReuseMappings && !order.manual_confirmed_at)} />}
                {result.canRecordPacking && item.mapping && completeCookieMapping(item) && order.packing &&
                  (order.packing.state === "ready" || order.packing.state === "missing") &&
                  <OrderPackagingEditor key={JSON.stringify(item.mapping.packaging)} orderId={order.id} item={item} busy={busy} save={save} />}
              </li>)}</ul>
            {order.packing && <OrderPacking orderId={order.id} packing={order.packing} busy={busy} save={save} />}
            {order.status === "held"
              ? <p>Payment due. {openOrders && <Button tone="secondary" onClick={openOrders}>Open Orders to record payment</Button>}</p>
              : <div><Button tone="secondary" disabled={busy} onClick={() => void save({ action: "pickup", orderId: order.id })}>Mark pickup complete</Button></div>}
          </article>)}
          {result.data.orders.some((order) => order.picked_up_at) &&
            <div><details><summary>Completed pickups</summary><ul>{result.data.orders.filter((order) => order.picked_up_at)
              .map((order) => <li key={order.id}>{pickupLabel(order.pickup_at)} · {order.buyer}</li>)}</ul></details></div>}
        </section>
      </div>
      <section className="panel stack"><h3>What to buy</h3>
        {openInventory ? <div><Button tone="secondary" onClick={openInventory}>Inventory and groceries</Button></div> : <>
        {!plan.shortages.length && <p>Map recipes and packaging to see the shopping list.</p>}
        {plan.shortages.map((item) => <form className="line" key={item.key + item.revision} onSubmit={(event) => {
          event.preventDefault();
          const quantity = new FormData(event.currentTarget).get("quantity");
          void save({ action: "stock", key: item.key, quantity: Number(quantity), revision: item.revision });
        }}>
          <span><strong>{item.name}</strong> · Need {item.amount.toSignificantDigits(5).toString()} {item.unit}
            {item.shortage !== null ? ` · Buy ${item.shortage.toSignificantDigits(5)} ${item.unit}` : " · Count stock first"}</span>
          {!demo && <><Field label={`${item.name} on hand (${item.unit})`}><input name="quantity" type="number" min="0" step="any" required defaultValue={item.onHand ?? undefined} /></Field>
            <Button type="submit" tone="secondary" disabled={busy}>Save stock</Button></>}
        </form>)}
        </>}
      </section>
      {(plan.refundReview.length > 0 || plan.unresolved.length > 0) && <section className="panel stack">
        <h3>Needs review</h3>
        {plan.unresolved.map((order) => <p key={order.id}>Payment not confirmed · order {order.id} · {pickupLabel(order.pickup_at)}</p>)}
        {plan.refundReview.map((order) => <RefundReview key={order.id + order.refund} order={order} save={save} busy={busy} />)}
      </section>}
      {client && <BakeryAlerts client={client} />}
      {!demo && <BakeryControls windows={result.data.windows} availability={result.availability} catalog={result.checkoutCatalog} canScheduleSms={result.canScheduleSms} scheduledEmail={result.scheduledEmail}
        save={save} busy={busy} library={library} />}
    </>}
  </section>;
}

function SquareSync({ status, save, busy }: {
  status: SquareSyncStatus; busy: boolean; save: (action: DashboardAction) => Promise<boolean>;
}) {
  const stale = !status.checkedThrough || Date.now() - Date.parse(status.checkedThrough) > 20 * 60_000;
  const reasons: Record<string, string> = {
    unlinked: "Payment could not be matched to a pickup",
    provider_unavailable: "Square or the bakery database was unavailable",
    invalid_provider_record: "Square returned a record the bakery could not verify",
    order_conflict: "Square order changes need review",
  };
  return <section className="panel stack" aria-labelledby="square-sync-heading">
    <h3 id="square-sync-heading">Square sync</h3>
    {stale && <p className="notice warning">Saved orders may be out of date.</p>}
    <p>{status.checkedThrough ? `Payments checked through ${pickupLabel(status.checkedThrough)}` : "First payment check pending"}
      {status.pending > 0 && ` · ${status.pending} awaiting reconciliation`}</p>
    <details>
      <summary>{status.issues.length ? `Sync issues (${status.issues.length})` : "Connection details"}</summary>
      <p>{status.lastWebhookAt ? `Last Square event received ${pickupLabel(status.lastWebhookAt)}` : "No Square events received yet."}</p>
      {status.issues.length > 0 && <ul>{status.issues.map((issue) => <li key={issue.kind + issue.reference}>
        <p>{reasons[issue.reason] ?? "Square record needs review"} · {issue.kind} {issue.reference}
          {issue.needsReview ? " · Needs review" : " · Retry pending"}</p>
        <Button tone="secondary" disabled={busy} onClick={() =>
          void save({ action: "retry_square_record", kind: issue.kind, reference: issue.reference })}>Retry this record</Button>
      </li>)}</ul>}
    </details>
  </section>;
}

function RefundReview({ order, save, busy }: { order: Order; save: (action: DashboardAction) => Promise<boolean>; busy: boolean }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const cancelled = Object.fromEntries(order.items.map((item) => [item.id, Number(values.get(item.id))]));
    void save({ action: "resolve_refund", orderId: order.id, refund: order.refund, cancelled });
  }
  return <form className="stack" onSubmit={submit}>
    <p>{order.buyer} · ${(order.refund / 100).toFixed(2)} refunded. Enter the total units actually canceled for each item, including zero when none were canceled.</p>
    {order.items.map((item) => <Field label={`${item.label} units canceled`} key={item.id}>
      <input name={item.id} type="number" min="0" max={item.quantity} required /></Field>)}
    <div><Button type="submit" disabled={busy}>Confirm canceled quantities</Button></div>
  </form>;
}

function OrderPacking({ orderId, packing, busy, save }: {
  orderId: string; packing: NonNullable<Order["packing"]>; busy: boolean; save: (action: DashboardAction) => Promise<boolean>;
}) {
  if ("packedAt" in packing) {
    return <div className="stack compact">
      {packing.state === "review" ? <p role="status">Order changed after packing. Review the supplies already used in Inventory.</p> : <p>Packaging complete</p>}
      <small>{packing.costCents === null ? "Recorded packaging cost is unavailable." : `Packaging used · $${(packing.costCents / 100).toFixed(2)}`}</small>
    </div>;
  }
  return <details key={packing.token}><summary>Pack order</summary>
    {packing.issues.length > 0 && <ul>{packing.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
    {packing.state === "ready" && <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const usage = Object.fromEntries(packing.supplies.map(({ id }) => [id, Number(values.get(id))]));
      void save({ action: "record_packing", orderId, token: packing.token, usage });
    }}>
      <p>Check the quantities used. Saving deducts these supplies from inventory.</p>
      <div className="cols">{packing.supplies.map(({ id, name, unit, expected }) =>
        <Field label={`Used ${name} (${unit})`} key={id}><input type="number" name={id} min="0" max="100000000"
          step="0.000001" defaultValue={expected} required /></Field>)}</div>
      <div><Button type="submit" disabled={busy}>Record packaging used</Button></div>
    </form>}
  </details>;
}

function readPackaging(fields: FormData, count: number, fixed: boolean): PackagingSupply[] {
  return Array.from({ length: count }, (_, index) => ({
    name: String(fields.get(`packaging-name-${index}`) ?? "").trim(),
    quantity: fixed && index === 0 ? 1 : Number(fields.get(`packaging-quantity-${index}`)),
    unit: fixed && index === 0 ? "each" : String(fields.get(`packaging-unit-${index}`) ?? "").trim().toLowerCase(),
  })).filter((row) => row.name);
}

function PackagingFields({ count, adjust, existing, primary, fixed, required }: {
  count: number; adjust: (count: number) => void; existing: PackagingSupply[]; primary: string; fixed: boolean; required: boolean;
}) {
  return <>
    {Array.from({ length: count }, (_, index) => <div className="cols" key={index}>
      <Field label={index === 0 ? primary : `Additional supply ${index}`}>
        <input name={`packaging-name-${index}`} maxLength={100} defaultValue={existing[index]?.name} required={required || index > 0} />
      </Field>
      {!(fixed && index === 0) && <>
        <Field label={index === 0 ? "Packages per item" : `Additional supply ${index} per item`}>
          <input name={`packaging-quantity-${index}`} type="number" min="1" max="10000" defaultValue={existing[index]?.quantity ?? 1} required />
        </Field>
        <Field label={index === 0 ? "Packaging unit" : `Additional supply ${index} unit`}>
          <input name={`packaging-unit-${index}`} maxLength={30} defaultValue={existing[index]?.unit ?? "each"} required />
        </Field>
      </>}
    </div>)}
    <div className="actions">
      <Button tone="secondary" onClick={() => adjust(count + 1)} disabled={count >= 10}>Add packaging supply</Button>
      {count > 1 && <Button tone="secondary" onClick={() => adjust(count - 1)}>Remove last supply</Button>}
    </div>
  </>;
}

function OrderPackagingEditor({ orderId, item, busy, save }: {
  orderId: string; item: PickupLine; busy: boolean; save: (action: DashboardAction) => Promise<boolean>;
}) {
  const existing = item.mapping?.packaging ?? [];
  const [count, setCount] = useState(Math.max(existing.length, 1));
  const jar = item.miniJarFlavor != null;
  const box = item.cookieAllocation != null;
  return <details><summary>Edit packaging</summary><form className="stack" onSubmit={(event) => {
    event.preventDefault();
    const supplies = readPackaging(new FormData(event.currentTarget), count, jar || box);
    void save({ action: "set_packaging", orderId, lineId: item.id, supplies, expected: existing });
  }}>
    <PackagingFields count={count} adjust={setCount} existing={existing} required fixed={jar || box}
      primary={jar ? "Jar used for one item" : box ? "Box used for one item" : "Packaging name"} />
    <div><Button type="submit" disabled={busy}>Save packaging</Button></div>
  </form></details>;
}

function PickupRecipeForm({ library, orderId, item, save, busy, canReuse }: {
  library: Library; orderId: string; item: PickupLine; save: (action: DashboardAction) => Promise<boolean>; busy: boolean; canReuse?: boolean;
}) {
  const [rows, setRows] = useState(1);
  const [packageCount, setPackageCount] = useState(Math.max(item.mapping?.packaging.length ?? 0, 1));
  const allocation = item.cookieAllocation ? Object.entries(item.cookieAllocation) : null;
  const jarFlavor = item.miniJarFlavor;
  const fixedPackage = allocation !== null || jarFlavor != null;
  const recipes = library.versions.filter((version) => library.approvals[version.recipe_id] === version.id && testedProductionRecipe(version.document));
  const flavorName = (flavor: string) => flavor.replaceAll("-", " ");
  return <details><summary>{item.mapping ? "Review recipe mapping" : "Assign recipes for this item"}</summary>
    {jarFlavor === "" ? <p>Sync Square orders to verify the ordered jar flavor.</p> :
    allocation?.length === 0 ? <p>Sync Square orders to verify the cookie counts before mapping this box.</p> :
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const parts = allocation ? allocation.map(([flavor, units], index) => ({
        flavor, units, versionId: String(values.get("recipe-" + index)),
      })) : Array.from({ length: rows }, (_, index) => ({
        versionId: String(values.get("recipe-" + index)), units: Number(values.get("units-" + index)),
        ...(jarFlavor ? { flavor: jarFlavor } : {}),
      }));
      const packaging = readPackaging(values, packageCount, fixedPackage);
      void save({ action: "map_pickup_line", orderId, lineId: item.id, reusable: values.get("reusable") === "on", mapping: {
        parts, packaging,
      } });
    }}>
      <p>{jarFlavor ? "Choose the recipe for this flavor and enter the number of cookies packed in each jar."
        : allocation ? "Choose a production recipe for each ordered flavor." : "Enter the amount for one item sold."}</p>
      {!recipes.length && <p>Use Recipes to approve a tested version with an exact yield.</p>}
      {Array.from({ length: allocation?.length ?? rows }, (_, index) => {
        const selection = allocation?.[index];
        const flavor = selection?.[0] ?? jarFlavor ?? undefined;
        return <div className="cols" key={selection?.[0] ?? index}>
        <Field label={selection ? `Recipe for ${selection[1]} × ${flavorName(selection[0])}` : jarFlavor ? `Recipe for ${flavorName(jarFlavor)}` : "Recipe " + (index + 1)}><select name={"recipe-" + index}
          defaultValue={item.mapping?.parts.find((part) => part.flavor === flavor && recipes.some((recipe) => recipe.id === part.versionId))?.versionId ?? ""} required>
          <option value="" disabled>Select a tested recipe</option>
          {recipes.map(({ id, document }) => <option key={id} value={id}>{document.name} · {
            document.doughYield ? `${document.doughYield.portionGrams} g dough per piece` : `${document.yieldLow} ${document.yieldUnit}`
          }</option>)}
        </select></Field>
        {!selection && <Field label={jarFlavor ? "Cookies packed per jar" : "Bake units per item for recipe " + (index + 1)}>
          <input name={"units-" + index} type="number" min="1" max="10000" required
            defaultValue={jarFlavor ? item.mapping?.parts.find((part) => part.flavor === jarFlavor)?.units : undefined} />
        </Field>}
      </div>;
      })}
      {!fixedPackage && <div><Button tone="secondary" onClick={() => setRows(rows + 1)} disabled={rows >= 20}>Add recipe</Button>
        {rows > 1 && <Button tone="secondary" onClick={() => setRows(rows - 1)}>Remove last recipe</Button>}</div>}
      <PackagingFields count={packageCount} adjust={setPackageCount} existing={item.mapping?.packaging ?? []} fixed={fixedPackage}
        required={fixedPackage || packageCount > 1} primary={jarFlavor ? "Jar used for one item" : allocation ? "Box used for one item" : "Packaging name"} />
      {canReuse && <label className="line"><input name="reusable" type="checkbox" />Use for future orders with this exact product and flavor selection</label>}
      <div><Button type="submit" disabled={busy || !recipes.length}>Save recipe mapping</Button></div>
    </form>}
  </details>;
}
