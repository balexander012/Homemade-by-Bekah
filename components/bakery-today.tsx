"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { bakeryRequest } from "@/lib/bakery-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { closedAvailability, completeCookieMapping, pickupLabel, productionPlan, remaining, testedProductionRecipe, type CatalogProductionProfile, type CheckoutCatalogItem, type Dashboard, type DashboardAction, type Order, type PickupLine, type PublicAvailability, type SandboxPickup, type ScheduledWindowEmail, type SquareSyncStatus } from "@/lib/bakery-orders";
import type { MoneyData } from "./notebook/money";
import { WeekSalesCard } from "./notebook/charts";
import { salesByProduct, type FinanceSummary } from "@/lib/bakery-finance";
import { addDays, dateLabel, easternDate, type Library } from "@/lib/domain";
import { designCatalog, designDashboard, designFinance, designStock, kitchenPreview } from "@/lib/design-preview";
import { BakeryAlerts } from "./bakery-alerts";
import { FulfillmentBoard } from "./fulfillment-board";
import { bakeRows, KitchenOverview, type TodayBakeActivity, type TodayRevenue, type TodayShopping } from "./kitchen-overview";
import { forecastInventory, type InventorySnapshot } from "@/lib/bakery-inventory";
import Decimal from "decimal.js";
import type { OrderHistoryDetail } from "@/lib/bakery-order-history";
import type { OrderingDisplay } from "@/lib/ordering-display";
import { PackagingFields, readPackaging } from "./bakery-packaging-fields";
import { BakeryControls } from "./bakery-controls";
import { PageHeader, PageSkeleton, SectionLabel } from "./notebook/primitives";
import { Button, Field, Status, message } from "./ui";

type DashboardResult = { data: Dashboard; availability: PublicAvailability; storefrontStatus?: OrderingDisplay | null; sandboxPickups?: SandboxPickup[] | null; canSyncSquare?: boolean; canReuseMappings?: boolean; canRecordPacking?: boolean; canManageOrdering?: boolean; canManageProductPhotos?: boolean; canSendOrderEmail?: boolean; checkoutCatalog?: CheckoutCatalogItem[] | null; catalogProduction?: CatalogProductionProfile[] | null; canScheduleSms?: boolean; scheduledEmail?: ScheduledWindowEmail[] | null; squareSync?: SquareSyncStatus | null };
const sampleOrders: Dashboard = {
  windows: [], stock: [], orders: [
    { id: "00000000-0000-4000-8000-000000000001", buyer: "Sample buyer", pickup_at: "2026-12-12T15:00:00Z",
      status: "paid", picked_up_at: null, test: false, total: 2400, refund: 0, refund_reviewed: 0, cancelled_lines: {},
      items: [{ id: "sample-cookies", label: "Chocolate chip cookie box", quantity: 2, mapping: null }],
      packing: { state: "ready", token: "00000000000000000000000000000000", issues: [],
        supplies: [{ id: "00000000-0000-4000-8000-000000000002", name: "Six-cookie carton", unit: "each", expected: 2 }] } },
  ],
};

type KitchenView = "today" | "pickups" | "website" | "shopping" | "bake";
export function BakeryToday({ view, today, client, workspace, library, readyActionEnabled, activity, tasks, showRecipe, startBake, openOrders, openShopping, openWebsite, openInventory, openFinance, openProduction }: {
  view: KitchenView; today: string; client: SupabaseClient | null; workspace: string; library: Library; readyActionEnabled?: boolean; activity?: TodayBakeActivity;
  tasks?: { count: number; title: string; open: () => void };
  showRecipe: (id: string) => void; startBake: (version: string, target: number, day: string, batch?: string) => void;
  openOrders: (id?: string) => void; openShopping: () => void; openWebsite: () => void;
  openInventory?: () => void; openFinance?: () => void; openProduction?: (day: string, batch?: string) => void;
}) {
  const demo = client === null && process.env.NEXT_PUBLIC_BAKERY_DASHBOARD_DEMO === "1";
  const enabled = demo || (client !== null && process.env.NEXT_PUBLIC_BAKERY_DASHBOARD === "1");
  const [result, setResult] = useState<DashboardResult | null>(() => demo
    ? kitchenPreview ? designDashboard(today, new URLSearchParams(window.location.search).get("scenario") === "pickup-day")
      : { data: sampleOrders, availability: closedAvailability } : null);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingRequest = useRef(false);
  const [board, setBoard] = useState(false);
  const [boardDetail, setBoardDetail] = useState<string>();
  const canReadInventory = Boolean(openInventory);
  const [requestedOrder, setRequestedOrder] = useState<string | null>(null);
  const plan = useMemo(() => result ? productionPlan(result.data, library) : null, [result, library]);
  const canReadFinance = Boolean(openFinance);
  const [ledger, setLedger] = useState<InventorySnapshot | undefined>(() => demo && kitchenPreview && view === "today" ? designStock(today) : undefined);
  const [revenue, setRevenue] = useState<TodayRevenue>();
  const [weekly, setWeekly] = useState<MoneyData>();
  useEffect(() => {
    if (view !== "today") return;
    const from = today.slice(0, 7) + "-01";
    const totals = (summary: FinanceSummary) => {
      const lines = salesByProduct(summary.productSales);
      if (!lines.length && summary.square.payments > 0) return;
      return { cents: lines.reduce((sum, product) => sum + product.gross, 0),
        partial: summary.productSalesTruncated || summary.missingPaymentRecords > 0 || summary.undatedPayments > 0 ||
          summary.productSales.length < summary.square.payments || summary.productSales.some(({ lines }) =>
            !lines.length || lines.some((line) => !line.name || !Number.isInteger(line.quantity) || !Number.isInteger(line.grossCents))) };
    };
    if (demo && kitchenPreview) { setRevenue(totals(designFinance(from, today))); return; }
    if (!client || !canReadFinance) return;
    const abort = new AbortController();
    const dates = new URLSearchParams({ from, through: today });
    void bakeryRequest<FinanceSummary>(client, workspace, "finance?" + dates, undefined, abort.signal)
      .then((summary) => { if (!abort.signal.aborted) setRevenue(totals(summary)); }).catch(() => {});
    const month = bakeryRequest<MoneyData>(client, workspace, "costs?" + dates, undefined, abort.signal);
    const week = bakeryRequest<MoneyData>(client, workspace, "costs?" + new URLSearchParams({ from: addDays(today,-6), through: today }), undefined, abort.signal);
    void month.then(({ summary }) => setRevenue({ cents: summary.sales * 100, partial: summary.paymentIncomplete })).catch(() => {});
    void week.then((payload) => { if (!abort.signal.aborted) setWeekly(payload); }).catch(() => {});
    return () => abort.abort();
  }, [client, canReadFinance, demo, workspace, view, today]);
  useEffect(() => {
    if (!client || !canReadInventory || view !== "today") return;
    const abort = new AbortController();
    void bakeryRequest<InventorySnapshot>(client, workspace, "inventory", undefined, abort.signal)
      .then((stock) => { if (!abort.signal.aborted) setLedger(stock); }).catch(() => {});
    return () => abort.abort();
  }, [client, canReadInventory, workspace, view]);
  const shopping = useMemo<TodayShopping | undefined>(() => {
    if (!plan) return;
    if (ledger) {
      const forecast = forecastInventory(plan.datedDemand, ledger, {
        incoming: (ledger.shopping ?? []).flatMap((row) => row.state === "purchased" && row.quantity && row.item_id && row.expected_on
          ? [{ itemId: row.item_id, day: row.expected_on, quantity: new Decimal(row.quantity) }] : []),
        otherCommitments: plan.otherCommitments,
      });
      const incomplete = Boolean(plan.missing.length || forecast.missingConversions.length || forecast.days.some(({ missing }) => missing === null));
      if (!forecast.shopping.length) return { count: 0, partial: incomplete };
      const prices = forecast.shopping.flatMap((row) => row.estimatedCents == null ? [] : [row.estimatedCents.toNumber()]);
      return { count: forecast.shopping.length, by: forecast.shopping.map(({ day }) => day).sort()[0],
        cents: prices.length ? prices.reduce((sum, cents) => sum + cents, 0) : undefined,
        partial: prices.length !== forecast.shopping.length || incomplete };
    }
    const needed = new Set(plan.shortages.filter(({ shortage }) => shortage?.gt(0)).map(({ name, unit }) => JSON.stringify([name, unit])));
    const by = plan.datedDemand.filter(({ name, unit }) => needed.has(JSON.stringify([name, unit]))).map(({ day }) => day).sort()[0];
    return { count: needed.size, by };
  }, [plan, ledger]);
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
      if (view !== "bake" && current.canSyncSquare) {
        try { setResult(await request({ action: "sync_square_pickups", automatic: true })); }
        catch (error) { setFailure(`Square refresh failed. Showing saved orders. ${message(error)}`); }
      }
    } catch (error) { setResult(null); setFailure(message(error)); }
    finally { pendingRequest.current = false; setBusy(false); }
  }, [request, view]);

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

  const title = { today: "Today’s Plan", pickups: "Pickups", website: "Website", shopping: "Shopping", bake: "Production schedule" }[view];
  const controls = result && !demo && <BakeryControls windows={result.data.windows} availability={result.availability}
    catalog={result.checkoutCatalog} catalogProduction={result.catalogProduction} canScheduleSms={result.canScheduleSms}
    scheduledEmail={result.scheduledEmail} canManageOrdering={result.canManageOrdering} canManageProductPhotos={result.canManageProductPhotos} canSendOrderEmail={result.canSendOrderEmail} save={save} busy={busy} library={library} />;
  const sync = result?.squareSync && <SquareSync status={result.squareSync} busy={busy} save={save} />;
  const review = plan && <>
    {plan.missing.length > 0 && <ul className="kitchen-issues">{plan.missing.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
    {plan.unresolved.map((order) => <p key={order.id}>Confirm payment for {pickupLabel(order.pickup_at)}.</p>)}
    {plan.refundReview.map((order) => <RefundReview key={order.id + order.refund} order={order} save={save} busy={busy} />)}
    {sync}
  </>;
  const refreshAction = (label?: string) => client && <Button tone="secondary" disabled={busy} onClick={() => {
    if (result?.canSyncSquare) void save({ action: "sync_square_pickups" });
    else void refresh();
  }}>{label ?? (result?.canSyncSquare ? "Sync Square orders" : "Refresh orders")}</Button>;
  const feedback = <>
    {failure && <p role="alert" className="notice error">{failure}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {!result && !failure && <PageSkeleton label="Checking orders" />}
  </>;
  if (!enabled) return <section className="stack"><h1>{title}</h1><p className="muted">Ordering tools are unavailable on this connection.</p></section>;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format());
  const greeting = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  if (view === "today") return <div className="stack nb-today">
    <PageHeader eyebrow={dateLabel(today)} title={<>Good {greeting}, <em>Bekah</em></>} />
    {feedback}
    {result && plan && <KitchenOverview today={today} data={result.data} availability={result.availability} storefrontStatus={result.storefrontStatus}
      plan={plan} sync={result.squareSync ?? undefined} demo={demo} busy={busy} review={review} tools={refreshAction()}
      initialOrder={requestedOrder} activity={activity} shopping={shopping} revenue={revenue} tasks={tasks}
      weekly={weekly && openFinance && <WeekSalesCard days={weekly.summary.days} sales={weekly.summary.sales}
        profit={weekly.summary.profit} change={weekly.change} estimate={weekly.summary.materialsIncomplete || weekly.summary.paymentIncomplete ||
          weekly.summary.feeEstimated || weekly.products.some(({ missing_ingredients }) => missing_ingredients.length > 0)} open={openFinance} />}
      orderTools={(order) => <>
        {client && readyActionEnabled && easternDate(new Date(order.pickup_at)) === today &&
          <PickupKitchenActions client={client} workspace={workspace} orderId={order.id} />}
        {order.items.filter((item) => remaining(order, item) > 0).map((item) =>
          !demo && (!item.mapping || !completeCookieMapping(item)) ? <PickupRecipeForm key={item.id} library={library}
            orderId={order.id} item={item} save={save} busy={busy} canReuse={Boolean(result.canReuseMappings && !order.manual_confirmed_at)} /> : null)}
        {order.packing && <OrderPacking orderId={order.id} packing={order.packing} save={save} busy={busy} />}
      </>}
      showRecipe={showRecipe} startBake={startBake} openOrders={openOrders} openWebsite={openWebsite}
      openShopping={openShopping} openProduction={openProduction}
      markPickup={(id) => save({ action: "pickup", orderId: id })} />}
  </div>;
  if (view === "bake") {
    const rows = plan ? bakeRows(plan).filter(({ batch }) => batch && batch.status !== "complete") : [];
    if (!rows.length) return failure ? feedback : null;
    const dates = [...new Set(rows.map(({ batch }) => batch!.scheduled_on))].sort();
    return <section className="scheduled-bakes stack" aria-label={title}>
      <SectionLabel>{title}</SectionLabel>
      <div className="nb-schedule-grid">{dates.map((day) => <div key={day} className="bake-date-group">
        <h3>{dateLabel(day)}</h3>
        {rows.filter(({ batch }) => batch?.scheduled_on === day).map(({ bake, batch, count }) =>
          <div key={batch!.id} className="scheduled-bake-row">
            <span><strong>{bake.name}</strong><small>Pickup {dateLabel(bake.day, { weekday: "short", month: "short", day: "numeric" })}</small></span>
            <span className="scheduled-quantity"><strong>{count}</strong> {bake.unit}</span>
            <Button tone="secondary" onClick={() => openProduction ? openProduction(bake.day, batch!.id) :
              startBake(bake.versionId, count, day, batch!.id)}>Open batch</Button>
          </div>)}
      </div>)}</div>
    </section>;
  }
  if (view === "website") return <section className="stack">
    <PageHeader title={title} eyebrow="madebybekah.com" action={<a className="nb-pill hb-tap" href="https://madebybekah.com/" data-tone="secondary" target="_blank" rel="noreferrer">Preview site</a>} />
    {feedback}
    {controls}
    {demo && kitchenPreview && result && <BakeryControls preview windows={[]} availability={result.availability} catalog={designCatalog}
      canManageOrdering={false} library={library} busy={false} save={save} />}
    {client && <BakeryAlerts client={client} />}
  </section>;
  return <section className="stack bakery-today" aria-labelledby="bakery-today-title">
    <div className="line"><h1 id="bakery-today-title">{title}</h1>
      <div className="actions">{view === "pickups" && refreshAction()}
        {view === "pickups" && openFinance && <Button tone="ghost" onClick={openFinance}>Sales and costs</Button>}</div>
    </div>
    {demo && <p className="muted">Practice orders only.</p>}
    {feedback}
    {view === "pickups" && sync}
    {view === "pickups" && result?.sandboxPickups && <section className="panel stack">
      <div className="line"><h3>Square Sandbox pickups</h3>
        <Button tone="secondary" disabled={busy} onClick={() => void save({ action: "sync_sandbox_pickups" })}>Sync Sandbox pickups</Button>
      </div>
      {result.sandboxPickups.length ? <ul>{result.sandboxPickups.map((order) =>
        <li key={order.id}><strong>{pickupLabel(order.pickup_at)}</strong> · {order.cancelled_at ? "Test pickup canceled" : order.picked_up_at ? "Test pickup completed" : order.status === "refunded" ? "Test refund" : "Test payment"}
          <ul>{order.items.map((item) => <li key={item.id}>{item.quantity} × {item.label}</li>)}</ul>
        </li>)}</ul> : <p>No reconciled test orders yet.</p>}
    </section>}
    {result && plan && <>
      {view === "pickups" && <div className="stack">
        {kitchenPreview && demo && <div className="actions" role="group" aria-label="Order layout">
          <Button tone={board ? "ghost" : "secondary"} aria-pressed={!board} onClick={() => setBoard(false)}>Schedule</Button>
          <Button tone={board ? "secondary" : "ghost"} aria-pressed={board} onClick={() => setBoard(true)}>Board</Button>
        </div>}
        {board && <FulfillmentBoard orders={result.data.orders} choose={(id) => {
          setBoardDetail(id);
          document.getElementById(`order-${id}`)?.scrollIntoView({ block: "center" });
        }} />}
        {board && boardDetail && !plan.orders.some(({ id }) => id === boardDetail) && (() => {
          const order = result.data.orders.find(({ id }) => id === boardDetail);
          return order && <section className="panel stack" aria-label="Order details">
            <strong>{order.buyer} · {pickupLabel(order.pickup_at)}</strong>
            <ul>{order.items.map((item) => <li key={item.id}>{item.quantity} × {item.label}</li>)}</ul>
          </section>;
        })()}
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
              ? <p>Payment due. {openOrders && <Button tone="secondary" onClick={() => openOrders(order.id)}>Open Orders to record payment</Button>}</p>
              : <div><Button tone="secondary" disabled={busy} onClick={() => void save({ action: "pickup", orderId: order.id })}>Mark pickup complete</Button></div>}
          </article>)}
          {result.data.orders.some((order) => order.picked_up_at) &&
            <div><details><summary>Completed pickups</summary><ul>{result.data.orders.filter((order) => order.picked_up_at)
              .map((order) => <li key={order.id}>{pickupLabel(order.pickup_at)} · {order.buyer}</li>)}</ul></details></div>}
        </section>
      </div>}
      {view === "shopping" && <section className="stack" aria-label="What to buy">
        {plan.missing.length > 0 && <p className="warning">Some orders still need recipes or packaging before shopping quantities can be calculated.</p>}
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
      </section>}
      {view === "pickups" && (plan.refundReview.length > 0 || plan.unresolved.length > 0) && <section className="panel stack">
        <h3>Needs review</h3>
        {plan.unresolved.map((order) => <p key={order.id}>Payment not confirmed · order {order.id} · {pickupLabel(order.pickup_at)}</p>)}
        {plan.refundReview.map((order) => <RefundReview key={order.id + order.refund} order={order} save={save} busy={busy} />)}
      </section>}

    </>}
  </section>;
}

function PickupKitchenActions({ client, workspace, orderId }: {
  client: SupabaseClient; workspace: string; orderId: string;
}) {
  const [state, setState] = useState<OrderHistoryDetail>();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void bakeryRequest<{ order: OrderHistoryDetail }>(client, workspace, "orders?id=" + orderId, undefined, controller.signal)
      .then(({ order }) => setState(order))
      .catch(() => { if (!controller.signal.aborted) setFailure("Open the order to check readiness."); });
    return () => controller.abort();
  }, [client, workspace, orderId]);

  async function advance(next: "preparing" | "ready") {
    if (!state || busy) return;
    setBusy(true);
    setFailure("");
    try {
      await bakeryRequest<{ saved: boolean }>(client, workspace, "orders", {
        id: orderId, revision: state.kitchen_revision, next,
      });
      const { order } = await bakeryRequest<{ order: OrderHistoryDetail }>(client, workspace, "orders?id=" + orderId);
      setState(order);
    } catch (error) { setFailure(message(error)); }
    finally { setBusy(false); }
  }

  const status = state?.square_fulfillment_state === "PREPARED" ? "ready" : state?.kitchen_state;
  return <div className="stack compact" aria-live="polite">
    {status === "new" && <div><Button tone="secondary" disabled={busy} onClick={() => void advance("preparing")}>Start prep</Button></div>}
    {status === "preparing" && <div><Button tone="secondary" disabled={busy} onClick={() => void advance("ready")}>Mark ready</Button></div>}
    {status === "ready" && <Status>Ready</Status>}
    {failure && <p className="warning">{failure}</p>}
  </div>;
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
