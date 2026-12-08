"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { ChevronRight, Ellipsis, RefreshCw, Search } from "lucide-react";
import { bakeryRequest } from "@/lib/bakery-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { historyFilter, manualChannels, orderViews, type HistoryFilter, type ManualOrderAction, type ManualPickupWindow, type OrderHistoryDetail, type OrderHistoryRow } from "@/lib/bakery-order-history";
import { openOrderCount, pickupLabel, remaining, type Dashboard, type PublicAvailability } from "@/lib/bakery-orders";
import { dateLabel, easternDate } from "@/lib/domain";
import { useCompact, useMacWidth } from "./notebook/compact";
import { PickupTime } from "./notebook/pickup-time";
import { PageSkeleton, Pill, SegmentedControl, StatusDot } from "./notebook/primitives";
import { Button, Field, message } from "./ui";
import { ManualOrderActions, ManualOrderForm } from "./bakery-manual-order";
import { BakeryCustomers } from "./bakery-customers";
import { FulfillmentBoard } from "./fulfillment-board";
import styles from "./bakery-operations.module.css";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function orderDateLabel(day: string) {
  return day === easternDate() ? "Today" : dateLabel(day, { weekday: "short", month: "short", day: "numeric" });
}

function paymentStatus(order: OrderHistoryRow | OrderHistoryDetail) {
  if (order.status === "refunded") return "Fully refunded";
  if (order.status === "paid") return order.refund ? "Partially refunded" : "Paid";
  if (order.status === "cancelled") return "Canceled payment";
  return "Payment pending";
}

function OrderStatus({ state }: { state: string }) {
  const tone = state === "Ready" || state === "Completed" ? "ready" :
    state === "Review fulfillment" || state === "Canceled" ? "danger" : state === "Preparing" ? "warn" : "muted";
  return <StatusDot tone={tone}>{state === "Completed" ? "Picked up" : state}</StatusDot>;
}

function pickupStatus(order: OrderHistoryRow | OrderHistoryDetail) {
  if (order.cancelled_at || order.status === "cancelled") return "Canceled";
  if (order.picked_up_at) return "Completed";
  if (order.status === "paying" || (order.status === "held" && !order.manual_confirmed_at)) return "Payment pending";
  if (order.refund > order.refund_reviewed) return "Review fulfillment";
  if (order.kitchen_state === "ready" || order.square_fulfillment_state === "PREPARED") return "Ready";
  if (order.kitchen_state === "preparing") return "Preparing";
  return "New";
}

export function BakeryOrderHistory({ client, workspace, back, initialOrderId, pickups }: {
  client: SupabaseClient | null; workspace: string; back: () => void; initialOrderId?: string; pickups?: () => void;
}) {
  const compact = useCompact();
  const mac = useMacWidth();
  const [openCount, setOpenCount] = useState<number>();
  const [ordering, setOrdering] = useState<PublicAvailability>();
  const [pendingPickup, setPendingPickup] = useState<{ id: string }>();
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [board, setBoard] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>(() => historyFilter.parse({}));
  const [orders, setOrders] = useState<OrderHistoryRow[]>([]);
  const [more, setMore] = useState(false);
  const [manualEnabled, setManualEnabled] = useState(false);
  const [customersEnabled, setCustomersEnabled] = useState(false);
  const [showCustomers, setShowCustomers] = useState(false);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<OrderHistoryDetail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [listing, setListing] = useState(false);
  const [reloading, setReloading] = useState(0);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const lastOpened = useRef<HTMLButtonElement | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const orderOptions = useRef<HTMLDetailsElement>(null);
  const skipDefaultSelection = useRef(false);
  const focusDetail = useRef(false);
  const detailRequest = useRef<AbortController | null>(null);
  const requestedOrder = useRef<string | undefined>(undefined);

  const request = useCallback(<T,>(query: URLSearchParams, update?: object, signal?: AbortSignal) =>
    bakeryRequest<T>(client, workspace, "orders?" + query, update, signal), [client, workspace]);

  useEffect(() => {
    if (!client) return;
    const abort = new AbortController();
    void bakeryRequest<{ data: Dashboard; availability: PublicAvailability }>(client, workspace, "dashboard", undefined, abort.signal)
      .then(({ data, availability }) => {
        if (abort.signal.aborted) return;
        setOrdering(availability);
        setOpenCount(openOrderCount(data.orders));
      }).catch(() => {});
    return () => abort.abort();
  }, [client, workspace, reloading]);

  useEffect(() => {
    if (!client) return;
    const abort = new AbortController();
    setListing(true);
    setError("");
    const query = new URLSearchParams({
      view: filter.view, query: filter.query, date: filter.date, dateField: filter.dateField, page: String(filter.page),
    });
    void request<{ orders: OrderHistoryRow[]; more: boolean; manualEnabled: boolean; customersEnabled: boolean }>(query, undefined, abort.signal)
      .then((result) => {
        if (abort.signal.aborted) return;
        setOrders(result.orders);
        setMore(result.more);
        setManualEnabled(result.manualEnabled ?? false);
        setCustomersEnabled(result.customersEnabled ?? false);
      })
      .catch((failure: unknown) => { if (!abort.signal.aborted) setError(message(failure)); })
      .finally(() => { if (!abort.signal.aborted) setListing(false); });
    return () => abort.abort();
  }, [client, filter, reloading, request]);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && searchInput.current?.getClientRects().length) {
        event.preventDefault();
        searchInput.current.focus();
      } else if (event.key === "Escape" && document.activeElement === searchInput.current && searchInput.current) {
        searchInput.current.value = "";
        searchInput.current.form?.requestSubmit();
      }
    }
    window.addEventListener("keydown",key);
    return () => window.removeEventListener("keydown",key);
  }, []);

  function setView(view: HistoryFilter["view"]) {
    skipDefaultSelection.current = false;
    setFilter((current) => ({ ...current, view, page: 0 }));
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = historyFilter.safeParse({ ...filter, ...Object.fromEntries(new FormData(event.currentTarget)), page: 0 });
    if (parsed.success) {
      skipDefaultSelection.current = false;
      setFilter(parsed.data);
      if (orderOptions.current) orderOptions.current.open = false;
    } else setError("Choose a valid order date and search term.");
  }

  const show = useCallback(async (id: string, focus = true) => {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setLoading(true);
    setError("");
    try {
      const result = await request<{ order: OrderHistoryDetail }>(new URLSearchParams({ id }), undefined, controller.signal);
      if (controller.signal.aborted) return;
      focusDetail.current = focus;
      setSelected(result.order);
    } catch (failure) { if (!controller.signal.aborted) setError(message(failure)); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [request]);

  useEffect(() => () => {
    detailRequest.current?.abort();
    requestedOrder.current = undefined;
  }, []);

  useEffect(() => {
    if (client && initialOrderId && requestedOrder.current !== initialOrderId) {
      requestedOrder.current = initialOrderId;
      void show(initialOrderId);
    } else if (!initialOrderId) requestedOrder.current = undefined;
  }, [client, initialOrderId, show]);

  useEffect(() => {
    if (!mac || listing || loading || adding || showCustomers || skipDefaultSelection.current ||
        initialOrderId || new URLSearchParams(window.location.search).has("order")) return;
    if (selected && (orders.some(({ id }) => id === selected.id) || board)) return;
    const first = orders[0];
    if (first) {
      skipDefaultSelection.current = true;
      void show(first.id, false);
    } else if (selected) setSelected(null);
  }, [mac, listing, loading, adding, showCustomers, initialOrderId, orders, selected, board, show]);

  useEffect(() => {
    function sync() {
      const id = new URLSearchParams(window.location.search).get("order");
      if (id && id !== "pickups") void show(id);
      else {
        detailRequest.current?.abort();
        setLoading(false);
        skipDefaultSelection.current = false;
        setSelected(null);
      }
    }
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [show]);

  function openDetails(id: string) {
    if (new URLSearchParams(window.location.search).get("order") !== id)
      window.history.pushState({ bekahOrderDetail: true }, "", "/orders?order=" + encodeURIComponent(id));
    if (selected?.id === id) detailHeading.current?.focus({ preventScroll: true });
    else void show(id);
  }

  useEffect(() => {
    if (selected && focusDetail.current) {
      detailHeading.current?.focus({ preventScroll: true });
      focusDetail.current = false;
    }
  }, [selected]);

  async function step(order: OrderHistoryDetail, next: "preparing" | "ready") {
    setLoading(true);
    setError("");
    try {
      await request(new URLSearchParams(), { id: order.id, revision: order.kitchen_revision, next });
      await show(order.id);
      setReloading((value) => value + 1);
    } catch (failure) { setError(message(failure)); }
    finally { setLoading(false); }
  }

  async function completePickup(order: { id: string }) {
    setLoading(true);
    setError("");
    try {
      await bakeryRequest(client, workspace, "dashboard", { action: "pickup", orderId: order.id });
      if (selected?.id === order.id) await show(order.id);
      setReloading((value) => value + 1);
    } catch (failure) { setError(message(failure)); }
    finally { setLoading(false); setPendingPickup(undefined); }
  }

  function queuePickup(order: { id: string }) {
    if (pendingTimer.current || pendingPickup || loading) return;
    setPendingPickup(order);
    pendingTimer.current = setTimeout(() => {
      pendingTimer.current = null;
      void completePickup(order);
    }, 5000);
  }

  function undoPickup() {
    if (!pendingTimer.current) return;
    clearTimeout(pendingTimer.current);
    pendingTimer.current = null;
    setPendingPickup(undefined);
  }

  function closeDetails() {
    if (window.history.state?.bekahOrderDetail) window.history.back();
    else {
      skipDefaultSelection.current = true;
      window.history.replaceState(null, "", "/orders");
      setSelected(null);
    }
    window.requestAnimationFrame(() => lastOpened.current?.focus());
  }

  const availability = useCallback(() => request<{ windows: ManualPickupWindow[]; enabled: boolean }>(
    new URLSearchParams({ manualPickups: "1" })), [request]);

  async function saveManual(action: ManualOrderAction) {
    const { id } = await request<{ id: string }>(new URLSearchParams(), action);
    setAdding(false);
    await show(id);
    setReloading((value) => value + 1);
  }

  if (showCustomers) return <BakeryCustomers client={client} workspace={workspace} order={selected?.id}
    back={() => setShowCustomers(false)} showOrder={(id) => { setShowCustomers(false); void show(id); }} />;

  const days = new Map<string, OrderHistoryRow[]>();
  for (const order of orders) {
    const day = easternDate(new Date(order.pickup_at));
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(order);
  }

  return <section className={`nb-order-page ${styles.operationalPage}`} data-selected={Boolean(selected && !adding)} aria-labelledby="order-history-title">
    <div className="nb-order-main stack">
      <header className="nb-page-header nb-orders-heading">
        <div className="nb-order-title">
          {openCount !== undefined && <p>{openCount} open {openCount === 1 ? "order" : "orders"}</p>}
          <h1 id="order-history-title">Orders</h1>
        </div>
        {client && !adding && <>
          <SegmentedControl label="Orders" value={filter.view} options={[
            { value: "upcoming", label: "Pickups" }, { value: "new", label: "New" }, { value: "all", label: "All" },
          ] as const} onChange={(view) => { setBoard(false); setView(view); }} />
          <div className="nb-order-header-actions">
            <form className="nb-order-header-search nb-search" role="search" onSubmit={search}>
              <button type="submit" aria-label="Submit order search"><Search size={15} aria-hidden="true" /></button>
              <input ref={searchInput} name="query" type="search" maxLength={100}
                placeholder="Search" aria-label="Search orders" defaultValue={filter.query} />
              <kbd aria-hidden="true">⌘K</kbd>
            </form>
            {ordering && <StatusDot tone={ordering.open ? "ready" : "muted"}>{ordering.open ? "Ordering open" : "Ordering closed"}</StatusDot>}
            <details className="nb-order-options" ref={orderOptions}>
              <summary aria-label="Order options"><Ellipsis size={20} aria-hidden="true" /></summary>
              <div className="nb-order-menu stack compact">
                <button type="button" aria-pressed={board} onClick={() => {
                  setBoard(!board);
                  if (!board && filter.view === "upcoming" && !filter.date && !filter.query) setView("all");
                  if (orderOptions.current) orderOptions.current.open = false;
                }}>{board ? "Show pickup list" : "Open fulfillment board"}</button>
                <button type="button" disabled={loading} onClick={() => {
                  setReloading((value) => value + 1);
                  if (orderOptions.current) orderOptions.current.open = false;
                }}><RefreshCw size={15} aria-hidden="true" /> Refresh orders</button>
                {customersEnabled && <button type="button" onClick={() => setShowCustomers(true)}>{selected ? "Customer record" : "Customers"}</button>}
                {manualEnabled && <button disabled={loading} type="button" onClick={() => setAdding(true)}>Add manual order</button>}
                {pickups ? <button type="button" onClick={pickups}>Prep and packing</button> :
                  <button type="button" onClick={back}>Back to Home</button>}
                <form className="stack compact" key={JSON.stringify(filter)} onSubmit={search}>
                  <Field label="Show"><select name="view" defaultValue={filter.view}>
                    {orderViews.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
                  <Field label="Date type"><select name="dateField" defaultValue={filter.dateField}><option value="pickup">Pickup date</option><option value="placed">Date placed</option></select></Field>
                  <Field label="Date"><input name="date" type="date" defaultValue={filter.date} /></Field>
                  <Button type="submit" disabled={loading} tone="secondary">Apply filters</Button>
                </form>
              </div>
            </details>
          </div>
        </>}
      </header>
      {!client && <p>Sign in to see order history.</p>}
      {error && <p role="alert" className="notice error">{error}</p>}
      {adding && <ManualOrderForm save={saveManual} availability={availability} back={() => setAdding(false)} />}
      {client && !adding && <div className="stack nb-order-index">
        <div className={`stack ${styles.divideGroups}`} aria-busy={loading || listing}>
          {(loading || listing) && !selected && <PageSkeleton label="Checking orders" />}
          {!listing && !loading && !orders.length && !error && <p className="muted">No orders match these filters.</p>}
          {board && orders.length > 0 && <FulfillmentBoard orders={orders} busy={loading} choose={(id, button) => {
            lastOpened.current = button;
            openDetails(id);
          }} />}
          {!board && [...days].map(([day, rows]) => <section key={day} aria-label={orderDateLabel(day)}>
            <h2 className={styles.dateHeading}>{orderDateLabel(day)}</h2>
            <ul className={styles.dividedList}>{rows.map((order) => {
              const pickup = pickupStatus(order);
              const pay = paymentStatus(order);
              const pending = pendingPickup?.id === order.id;
              const mayComplete = pickup === "Ready" && (order.status === "paid" || order.status === "refunded" && order.refund === order.refund_reviewed);
              return <li key={order.id} className="nb-order-line">
                <button className={styles.orderRow} type="button" disabled={loading} onClick={(event) => {
                  lastOpened.current = event.currentTarget;
                  openDetails(order.id);
                }} aria-label={`View order for ${order.buyer}`} aria-current={selected?.id === order.id ? "true" : undefined}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                    const selector = '.nb-order-line button[aria-describedby]';
                    const list = Array.from(event.currentTarget.closest(".nb-order-index")?.querySelectorAll<HTMLButtonElement>(selector) ?? []);
                    const target = list[list.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
                    if (target) { event.preventDefault(); target.focus(); }
                  }}
                  aria-describedby={`pickup-time-${order.id} pickup-items-${order.id} pickup-status-${order.id}`}>
                  <PickupTime id={`pickup-time-${order.id}`} dateTime={order.pickup_at} />
                  <span className={styles.orderSummary}><strong>{order.buyer}</strong>
                    <span id={`pickup-items-${order.id}`} className="muted">{order.items.map((line) => `${line.quantity} × ${line.label}`).join(", ")}{compact && " · " + currency.format(order.total / 100)}</span>
                    <span id={`pickup-status-${order.id}`} className={styles.orderState}><OrderStatus state={pending ? "Completed" : pickup} />{!compact && <small>{pay}{order.status === "paid" && " " + currency.format(order.total / 100)}</small>}</span>
                  </span>
                  {!mayComplete && <ChevronRight size={18} aria-hidden="true" />}
                </button>
                {mayComplete && <Pill small tone="secondary" disabled={Boolean(pendingPickup) || loading} onClick={() => queuePickup(order)}>
                  {pending ? "Picked up" : compact ? "Mark done" : "Mark picked up"}
                </Pill>}
              </li>;
            })}</ul>
          </section>)}
        </div>
        {(filter.page > 0 || more) && <div className="actions">
          <Button tone="secondary" disabled={loading || filter.page === 0} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Previous page</Button>
          <Button tone="secondary" disabled={loading || !more || filter.page === 200} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Next page</Button>
        </div>}
      </div>}
    </div>
    {selected && !adding && <OrderDetails key={selected.id} headingRef={detailHeading} order={selected} busy={loading} back={closeDetails}
        step={step} completePickup={queuePickup} manualSave={manualEnabled ? saveManual : undefined} availability={availability} />}
    {pendingPickup && <div className="nb-undo" role="status"><span>{loading ? "Saving pickup…" : "Marked picked up"}</span>
      <button type="button" disabled={loading} onClick={undoPickup}>Undo</button></div>}
  </section>;
}

function OrderDetails({ order, busy, back, step, completePickup, manualSave, availability, headingRef }: {
  headingRef: RefObject<HTMLHeadingElement | null>; completePickup: (order: OrderHistoryDetail) => void;
  availability: () => Promise<{ windows: ManualPickupWindow[]; enabled: boolean }>;
  order: OrderHistoryDetail; busy: boolean; back: () => void; manualSave?: (action: ManualOrderAction) => Promise<void>; step: (order: OrderHistoryDetail, next: "preparing" | "ready") => Promise<void>;
}) {
  const provider = order.provider;
  const manual = order.manual;
  const pickup = pickupStatus(order);
  const hasItems = order.items.some((line) => remaining(order, line) > 0);
  const canMove = (pickup === "New" || pickup === "Preparing") && hasItems;
  const canCompletePickup = pickup === "Ready" && hasItems && (order.status === "paid" ||
    order.status === "refunded" && order.refund === order.refund_reviewed);
  const priceRows = [
    { label: "Item subtotal", amount: provider?.subtotalCents ?? manual?.subtotal }, { label: "Discount", amount: provider?.discountCents ?? manual?.discount_cents },
    { label: "Tax", amount: provider?.taxCents ?? manual?.tax_cents }, { label: "Tip", amount: provider?.tipCents ?? manual?.tip_cents },
    { label: "Service charge", amount: provider?.serviceChargeCents }, { label: "Order total", amount: order.total },
    { label: "Refunded", amount: order.refund },
  ];
  return <article className={`stack nb-order-detail ${styles.orderDetail}`} aria-label={`Order for ${order.buyer}`}>
    <p className="nb-eyebrow">Order {order.id.slice(0, 8)}</p>
    <div className="line"><h2 ref={headingRef} tabIndex={-1}>{order.buyer}</h2><Button tone="ghost" onClick={back}>Back to orders</Button></div>
    <div className="line"><div className="stack compact">
      <time className={styles.numeric} dateTime={order.pickup_at}>{pickupLabel(order.pickup_at)}</time>
      <div className={styles.orderState}><OrderStatus state={pickup} /><small>{paymentStatus(order)}</small></div>
    </div>
    {canMove && <Button tone="secondary" disabled={busy} onClick={() => void step(order, pickup === "New" ? "preparing" : "ready")}>
      {pickup === "New" ? "Start preparing" : "Mark ready"}</Button>}
    {canCompletePickup && <Button disabled={busy} onClick={() => void completePickup(order)}>Mark pickup complete</Button>}
    </div>
    <h3>Items</h3>
    <ul className={styles.dividedList}>{order.items.map((line) => {
      const extras = provider?.lines?.find((item) => item.id === line.id);
      const gross = extras?.grossCents ?? (line.unitCents === undefined ? null : line.unitCents * line.quantity);
      const flavorCount = Object.entries(line.cookieAllocation ?? {});
      const flavorNote = flavorCount.length
        ? flavorCount.map(([flavor, count]) => `${count} × ${flavor}`).join(", ")
        : line.miniJarFlavor || extras?.note;
      return <li className={styles.itemDetail} key={line.id}>
        <strong className="nb-order-item"><b>{line.quantity}</b><span>{line.label}</span>{gross !== null && <span className="nb-order-line-price">{currency.format(gross / 100)}</span>}</strong>
        {remaining(order, line) < line.quantity && <small className="muted">{line.quantity - remaining(order, line)} canceled</small>}
        {flavorNote && !line.label.toLowerCase().includes(flavorNote.toLowerCase()) && <small>{flavorNote}</small>}
        {(extras?.modifiers?.length ?? 0) > 0 && <ul>{extras!.modifiers.map((modifier) =>
          <li key={modifier.id}>{[modifier.quantity, modifier.name].filter(Boolean).join(" × ") || "Modifier"}</li>)}</ul>}
      </li>;
    })}</ul>
    <p className="nb-order-total"><strong>Total</strong><strong>{currency.format(order.total / 100)}</strong></p>
    <p className="muted">{paymentStatus(order)}{(provider?.paymentCreatedAt || manual?.received_at) &&
      " · " + pickupLabel((provider?.paymentCreatedAt ?? manual?.received_at)!)}</p>
    {order.email && <a className="nb-pill hb-tap" data-tone="secondary" href={`mailto:${encodeURIComponent(order.email)}`}>Message</a>}
    {(provider?.instructions || manual?.instructions) && <p className="nb-order-note"><strong>Pickup instructions</strong> {provider?.instructions ?? manual?.instructions}</p>}
    <details className={styles.disclosure}><summary>Payment and contact</summary>
    {order.packing && "packedAt" in order.packing && <details>
      <summary>{order.packing.state === "review" ? "Review recorded packaging" : "Packaging complete"}</summary>
      <p>{pickupLabel(order.packing.packedAt)} · {order.packing.costCents === null
        ? "Cost unavailable" : currency.format(order.packing.costCents / 100)}</p>
      <ul>{order.packing.supplies.map(({ id, name, used, unit }) => <li key={id}>{used} {unit} · {name}</li>)}</ul>
    </details>}
    {order.materialCost && <details>
      <summary>Order material costs</summary>
      <dl>
        <dt>Ingredients</dt><dd>{order.materialCost.ingredientsCents !== null
          ? currency.format(order.materialCost.ingredientsCents / 100) : order.materialCost.knownIngredientCents !== null
            ? `Incomplete · ${currency.format(order.materialCost.knownIngredientCents / 100)} recorded` : "Incomplete"}</dd>
        <dt>Packaging</dt><dd>{order.materialCost.packagingCents !== null
          ? currency.format(order.materialCost.packagingCents / 100) : order.materialCost.knownPackagingCents !== null
            ? `Incomplete · ${currency.format(order.materialCost.knownPackagingCents / 100)} recorded` : "Incomplete"}</dd>
        <dt>Total materials</dt><dd>{order.materialCost.materialsCents === null ? "Incomplete" : currency.format(order.materialCost.materialsCents / 100)}</dd>
      </dl>
      {order.materialCost.issues.length > 0 && <ul>{order.materialCost.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
      {order.materialCost.lines.length > 0 && <ul>{order.materialCost.lines.map((line) => <li key={line.id}>
        {line.units} × {line.label} · {line.ingredientsCents === null ? "Ingredient cost incomplete"
          : `${currency.format(line.ingredientsCents / 100)} ingredients`}</li>)}</ul>}
    </details>}
    {(order.email || provider?.phone || manual?.phone) && <p>{[order.email, provider?.phone ?? manual?.phone].filter(Boolean).join(" · ")}</p>}
    <dl className={styles.dataList}>
      <dt>Order reference</dt><dd>{order.id}</dd>
      {order.square_order_id && <><dt>Square order</dt><dd>{order.square_order_id}</dd></>}
      {manual && <><dt>Order came from</dt><dd>{manualChannels.find(([value]) => value === manual.channel)?.[1]}</dd></>}
      {(provider?.placedAt || manual?.placed_at) && <><dt>Placed</dt><dd>{pickupLabel((provider?.placedAt ?? manual?.placed_at)!)}</dd></>}
      {provider?.paymentCreatedAt && <><dt>Payment created</dt><dd>{pickupLabel(provider.paymentCreatedAt)}</dd></>}
      {manual?.received_at && <><dt>Payment received</dt><dd>{pickupLabel(manual.received_at)} · {manual.payment_method === "cash" ? "Cash" : "External payment"}
        {manual.payment_reference && " · " + manual.payment_reference}</dd></>}
      <dt>Payment status</dt><dd>{paymentStatus(order)}</dd>
    </dl>
    {manual?.internal_note && <p><strong>Internal note</strong> {manual.internal_note}</p>}
    {manual?.cancellation_reason && <p><strong>Cancellation reason</strong> {manual.cancellation_reason}</p>}
    <dl className={styles.dataList}>{priceRows.filter(({ amount }) => typeof amount === "number").map(({ label, amount }) =>
      <div key={label}><dt>{label}</dt><dd>{currency.format(amount! / 100)}</dd></div>)}</dl>
    </details>
    {manualSave && manual && <ManualOrderActions key={order.kitchen_revision} order={order} save={manualSave} availability={availability} />}
    {!!order.audit?.length && <details><summary>Order activity</summary>
      <ul>{order.audit.map(({ action, at }, index) =>
        <li key={at + "/" + index}>{action.replaceAll("_", " ")} · {pickupLabel(at)}</li>)}</ul>
    </details>}
  </article>;
}
