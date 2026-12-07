"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { historyFilter, orderViews, type HistoryFilter, type OrderHistoryDetail, type OrderHistoryRow } from "@/lib/bakery-order-history";
import { pickupLabel, remaining } from "@/lib/bakery-orders";
import { Button, Field, message } from "./ui";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function pickupStatus(order: OrderHistoryRow | OrderHistoryDetail) {
  if (order.cancelled_at || order.status === "cancelled") return "Canceled";
  if (order.picked_up_at) return "Completed";
  if (order.status === "paying") return "Payment pending";
  if (order.status === "refunded" && order.refund > order.refund_reviewed) return "Review fulfillment";
  if (order.kitchen_state === "ready" || order.square_fulfillment_state === "PREPARED") return "Ready";
  if (order.kitchen_state === "preparing") return "Preparing";
  return "New";
}

export function BakeryOrderHistory({ client, workspace, back }: {
  client: SupabaseClient | null; workspace: string; back: () => void;
}) {
  const [filter, setFilter] = useState<HistoryFilter>(() => historyFilter.parse({}));
  const [orders, setOrders] = useState<OrderHistoryRow[]>([]);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<OrderHistoryDetail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [reloading, setReloading] = useState(0);

  const request = useCallback(async <T,>(query: URLSearchParams, update?: object, signal?: AbortSignal): Promise<T> => {
    const session = (await client?.auth.getSession())?.data.session;
    if (!session) throw new Error("Sign in to see bakery orders.");
    const response = await fetch("/api/bakery/orders?" + query, {
      method: update ? "POST" : "GET", cache: "no-store", signal,
      headers: { Authorization: "Bearer " + session.access_token, "X-Bakery-Workspace": workspace,
        ...(update ? { "Content-Type": "application/json" } : {}) },
      body: update ? JSON.stringify(update) : undefined,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Order records are unavailable.");
    return result as T;
  }, [client, workspace]);

  useEffect(() => {
    if (!client) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    const query = new URLSearchParams({
      view: filter.view, query: filter.query, date: filter.date, dateField: filter.dateField, page: String(filter.page),
    });
    void request<{ orders: OrderHistoryRow[]; more: boolean }>(query, undefined, abort.signal)
      .then((result) => { setOrders(result.orders); setMore(result.more); })
      .catch((failure: unknown) => { if (!abort.signal.aborted) setError(message(failure)); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [client, filter, reloading, request]);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const parsed = historyFilter.safeParse(values);
    if (parsed.success) {
      setSelected(null);
      setFilter(parsed.data);
    } else setError("Choose a valid order date and search term.");
  }

  async function show(id: string) {
    setLoading(true);
    setError("");
    try {
      const result = await request<{ order: OrderHistoryDetail }>(new URLSearchParams({ id }));
      setSelected(result.order);
    } catch (failure) { setError(message(failure)); }
    finally { setLoading(false); }
  }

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

  return <section className="stack" aria-labelledby="order-history-title">
    <div className="heading"><h1 id="order-history-title">Orders</h1><Button tone="secondary" onClick={back}>Back to Home</Button></div>
    {!client && <p>Sign in to see order history.</p>}
    {error && <p role="alert" className="notice error">{error}</p>}
    {client && !selected && <>
      <form className="panel stack" onSubmit={search}>
        <Field label="Search orders"><input name="query" type="search" maxLength={100} placeholder="Customer, reference or product" defaultValue={filter.query} /></Field>
        <div className="cols">
          <Field label="Show"><select name="view" defaultValue={filter.view}>{orderViews.map(([value, label]) =>
            <option key={value} value={value}>{label}</option>)}</select></Field>
          <Field label="Date type"><select name="dateField" defaultValue={filter.dateField}><option value="pickup">Pickup date</option><option value="placed">Date placed</option></select></Field>
          <Field label="Date"><input name="date" type="date" defaultValue={filter.date} /></Field>
        </div>
        <div className="actions"><Button type="submit" disabled={loading}>Apply filters</Button>
          <Button tone="secondary" disabled={loading} onClick={() => setReloading((value) => value + 1)}>Refresh</Button></div>
      </form>
      <div aria-busy={loading}>
        {loading && <p role="status">Checking orders…</p>}
        {!loading && !orders.length && !error && <p>No orders match these filters.</p>}
        {orders.length > 0 && <ul className="stack bakery-order-list">{orders.map((order) =>
          <li key={order.id} className="panel stack">
            <div className="line"><strong>{order.buyer}</strong><span>{pickupStatus(order)}</span></div>
            <p>{pickupLabel(order.pickup_at)} · {order.items.map((line) => line.quantity + " × " + line.label).join(", ")}</p>
            <div className="actions"><Button tone="secondary" disabled={loading} onClick={() => void show(order.id)} aria-label={`View order for ${order.buyer}`}>View order</Button></div>
          </li>)}</ul>}
      </div>
      {(filter.page > 0 || more) && <div className="actions">
        <Button tone="secondary" disabled={loading || filter.page === 0} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Previous page</Button>
        <Button tone="secondary" disabled={loading || !more || filter.page === 200} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Next page</Button>
      </div>}
    </>}
    {selected && <OrderDetails key={selected.id} order={selected} busy={loading} back={() => setSelected(null)} step={step} />}
  </section>;
}

function OrderDetails({ order, busy, back, step }: {
  order: OrderHistoryDetail; busy: boolean; back: () => void; step: (order: OrderHistoryDetail, next: "preparing" | "ready") => Promise<void>;
}) {
  const provider = order.provider;
  const pickup = pickupStatus(order);
  const canMove = (pickup === "New" || pickup === "Preparing") && order.items.some((line) => remaining(order, line) > 0);
  const priceRows = [
    { label: "Item subtotal", amount: provider?.subtotalCents }, { label: "Discount", amount: provider?.discountCents },
    { label: "Tax", amount: provider?.taxCents }, { label: "Tip", amount: provider?.tipCents },
    { label: "Service charge", amount: provider?.serviceChargeCents }, { label: "Order total", amount: order.total },
    { label: "Refunded", amount: order.refund },
  ];
  return <article className="panel stack" aria-label={`Order for ${order.buyer}`}>
    <div className="heading"><h2>{order.buyer}</h2><Button tone="secondary" onClick={back}>Back to orders</Button></div>
    <p>{pickup} · {pickupLabel(order.pickup_at)}</p>
    {(order.email || provider?.phone) && <p>{[order.email, provider?.phone].filter(Boolean).join(" · ")}</p>}
    <dl>
      <dt>Order reference</dt><dd>{order.id}</dd>
      {order.square_order_id && <><dt>Square order</dt><dd>{order.square_order_id}</dd></>}
      {provider?.placedAt && <><dt>Placed</dt><dd>{pickupLabel(provider.placedAt)}</dd></>}
      {provider?.paymentCreatedAt && <><dt>Payment created</dt><dd>{pickupLabel(provider.paymentCreatedAt)}</dd></>}
      <dt>Payment status</dt><dd>{order.status === "refunded" ? "Fully refunded" : order.status === "paid"
        ? order.refund ? "Partially refunded" : "Paid" : order.status === "cancelled" ? "Canceled" : "Pending"}</dd>
    </dl>
    <h3>Items</h3>
    <ul>{order.items.map((line) => {
      const extras = provider?.lines.find((item) => item.id === line.id);
      return <li key={line.id}>
        <strong>{line.quantity} × {line.label}</strong>
        {remaining(order, line) < line.quantity && <small> · {line.quantity - remaining(order, line)} canceled</small>}
        {(extras?.modifiers.length ?? 0) > 0 && <ul>{extras!.modifiers.map((modifier) =>
          <li key={modifier.id}>{[modifier.quantity, modifier.name].filter(Boolean).join(" × ") || "Modifier"}</li>)}</ul>}
      </li>;
    })}</ul>
    {provider?.instructions && <p><strong>Pickup instructions</strong> {provider.instructions}</p>}
    <dl>{priceRows.filter(({ amount }) => typeof amount === "number").map(({ label, amount }) =>
      <div key={label}><dt>{label}</dt><dd>{currency.format(amount! / 100)}</dd></div>)}</dl>
    {canMove && <div><Button disabled={busy} onClick={() => void step(order, pickup === "New" ? "preparing" : "ready")}>
      {pickup === "New" ? "Start preparing" : "Mark ready"}</Button></div>}
  </article>;
}
