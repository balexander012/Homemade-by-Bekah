"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CalendarDays, ChefHat, ChevronRight, CircleAlert, Package, ShoppingBag } from "lucide-react";
import { dateLabel, easternDate, zone } from "@/lib/domain";
import { pickupLabel, remaining, type Dashboard, type Order, type productionPlan, type PublicAvailability, type SquareSyncStatus } from "@/lib/bakery-orders";
import type { OrderingDisplay } from "@/lib/ordering-display";
import { Button, Status } from "./ui";

type Plan = ReturnType<typeof productionPlan>;
const shortDay = { weekday: "short", month: "short", day: "numeric" } as const;
const time = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" });
const until = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "numeric", minute: "2-digit" });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function bakeRows(plan: Plan) {
  return plan.bakes.flatMap((bake) => {
    const scheduled = plan.orders.filter(({ pickup_at }) => easternDate(new Date(pickup_at)) === bake.day)
      .flatMap(({ production }) => production ?? [])
      .filter(({ version_id }) => version_id === bake.versionId)
      .flatMap(({ batches }) => batches)
      .filter(({ status }) => status !== "canceled");
    return [
      ...scheduled.map((batch) => ({ bake, batch, count: batch.status === "complete"
        ? (batch.actual_yield ?? 0) - (batch.yield_waste ?? 0) : batch.target })),
      ...(bake.unplanned || scheduled.length === 0 ? [{ bake, batch: undefined, count: bake.unplanned || bake.target }] : []),
    ];
  }).sort((a, b) => (a.batch?.scheduled_on ?? a.bake.day).localeCompare(b.batch?.scheduled_on ?? b.bake.day)
    || a.bake.name.localeCompare(b.bake.name));
}
type BakeRow = ReturnType<typeof bakeRows>[number];
type Selected = { kind: "order"; id: string } | { kind: "bake"; key: string };
const bakeKey = ({ batch, bake }: BakeRow) => batch?.id ?? bake.day + bake.versionId;

function itemText(order: Order) {
  return order.items.map((line) => ({ label: line.label, quantity: remaining(order, line) }))
    .filter(({ quantity }) => quantity > 0);
}
function readiness(order: Order) {
  if (order.status === "held") return "Payment due";
  if (order.packing?.state === "packed") return "Packed";
  if (order.packing?.state === "review") return "Check packing";
  if (order.status === "refunded") return "Refund reviewed";
  return "Confirmed";
}

function PickupRow({ order, featured, selected, choose }: {
  order: Order; featured?: boolean; selected: boolean; choose: () => void;
}) {
  return <li className={featured ? "pickup-row pickup-featured" : "pickup-row"}>
    <button type="button" className="overview-row" onClick={choose} aria-expanded={selected} aria-controls="kitchen-detail">
      <span className="pickup-clock"><strong>{time.format(new Date(order.pickup_at))}</strong>
        <small>{dateLabel(easternDate(new Date(order.pickup_at)), shortDay)}</small></span>
      <span className="overview-copy">
        <strong>{order.buyer}</strong>
        <small>{itemText(order).map(({ label, quantity }) => quantity + " × " + label).join(", ")}</small>
        <Status>{readiness(order)}</Status>
      </span>
      <ChevronRight size={17} aria-hidden="true" />
    </button>
  </li>;
}

export function KitchenOverview({ today, data, availability, storefrontStatus, plan, sync, demo, busy, review, tools, initialOrder,
  showRecipe, startBake, openOrders, openWebsite, openShopping, openProduction, markPickup, orderTools }: {
  today: string; data: Dashboard; availability: PublicAvailability; storefrontStatus?: OrderingDisplay | null; plan: Plan; sync?: SquareSyncStatus;
  demo: boolean; busy: boolean; review: ReactNode; tools: ReactNode; initialOrder?: string | null;
  showRecipe: (id: string) => void; startBake: (id: string, target: number, date: string, batch?: string) => void;
  openOrders: (id?: string) => void; openWebsite: () => void; openShopping: () => void;
  openProduction?: (day: string, batch?: string) => void;
  markPickup: (id: string) => Promise<boolean>; orderTools: (order: Order) => ReactNode;
}) {
  const [selection, setSelection] = useState<Selected | null>();
  const detail = useRef<HTMLElement>(null);
  const [allBakes, exposeBakes] = useState(false);
  const [allPickups, exposePickups] = useState(false);
  const activeSelection = selection === undefined && initialOrder ? { kind: "order" as const, id: initialOrder } : selection;
  useEffect(() => {
    if (activeSelection && !window.matchMedia("(min-width: 1320px)").matches)
      detail.current?.scrollIntoView({ block: "nearest" });
  }, [activeSelection]);
  const rows = bakeRows(plan);
  const selectedOrder = activeSelection?.kind === "order" ? plan.orders.find(({ id }) => id === activeSelection.id) : undefined;
  const selectedBake = activeSelection?.kind === "bake" ? rows.find((row) => bakeKey(row) === activeSelection.key) : undefined;
  const pickupToday = plan.orders.filter(({ pickup_at }) => easternDate(new Date(pickup_at)) === today).slice(0, 2);
  const next = plan.orders[0];
  const highPriority = new Set(pickupToday.map(({ id }) => id));
  const rest = plan.orders.filter(({ id }) => !highPriority.has(id));
  const completed = data.orders.filter((order) => !order.test && order.picked_up_at);
  const shortages = plan.shortages.filter(({ shortage }) => shortage?.gt(0)).length;
  const attention = plan.missing.length + plan.unresolved.length + plan.refundReview.length + (sync?.issues.length ?? 0)
    + (sync && (!sync.checkedThrough || Date.now() - Date.parse(sync.checkedThrough) > 20 * 60_000) ? 1 : 0);
  const windowOrders = availability.id ? data.orders.filter((entry) => entry.window_id === availability.id && !entry.test &&
    !entry.cancelled_at && (entry.status === "paid" || entry.status === "refunded" && entry.refund < entry.total)) : [];
  const ordering = availability.open || storefrontStatus?.status === "open" ? "Ordering open"
    : storefrontStatus?.status === "full" ? "Pickup slots full"
      : availability.id || storefrontStatus?.status === "closed" ? "Ordering closed"
        : demo ? "Practice orders only." : "Ordering status unavailable";
  const cutoff = availability.open ? availability.closesAt : storefrontStatus?.status === "open" ? storefrontStatus.closesAt : undefined;

  function choose(order: Order) { setSelection({ kind: "order", id: order.id }); }
  function renderPickups(pickups: Order[], featured = false) {
    return pickups.map((order) => <PickupRow key={order.id} order={order} featured={featured}
      selected={selectedOrder?.id === order.id} choose={() => choose(order)} />);
  }
  return <section className="kitchen-overview" aria-label="Bakery orders">
    <div className="ordering-line">
      <Status>{ordering}</Status>
      {windowOrders.length > 0 && <span>{windowOrders.length} orders · {usd.format(windowOrders.reduce((amount, order) => amount + order.total - order.refund, 0) / 100)}</span>}
      {cutoff && <span>Closes {until.format(new Date(cutoff))}</span>}
      {!demo && <button type="button" className="today-text-link" onClick={openWebsite}>Website <ChevronRight size={15} aria-hidden="true" /></button>}
    </div>
    {pickupToday.length > 0 ? <section className="featured-pickups" aria-labelledby="today-pickup-title">
      <h2 id="today-pickup-title">Picking up today</h2>
      <ul className="overview-list">{renderPickups(pickupToday, true)}</ul>
    </section> : next && <section className="phone-next-pickup" aria-labelledby="next-pickup-title">
      <h2 id="next-pickup-title">Next pickup</h2>
      <ul className="overview-list">{renderPickups([next], true)}</ul>
    </section>}
    <div className={"kitchen-columns" + (selectedOrder || selectedBake ? " with-detail" : "")}>
      <section className="overview-section" aria-labelledby="bake-list-title">
        <div className="overview-title"><h2 id="bake-list-title"><ChefHat aria-hidden="true" size={20} />What to bake</h2>
          {openProduction && <button type="button" className="today-text-link" onClick={() => openProduction(today)}>Plan <ChevronRight size={15} aria-hidden="true" /></button>}</div>
        {rows.length ? <ul className="overview-list">{rows.slice(0, allBakes ? undefined : 3).map((row) =>
          <li key={bakeKey(row)}><button type="button" className="overview-row" aria-controls="kitchen-detail"
            aria-expanded={Boolean(selectedBake && bakeKey(selectedBake) === bakeKey(row))}
            onClick={() => setSelection({ kind: "bake", key: bakeKey(row) })}>
            <span className="bake-amount">{row.count}</span>
            <span className="overview-copy"><strong>{row.bake.name}</strong>
              <small>{row.batch ? "Bake " + dateLabel(row.batch.scheduled_on, shortDay) : "Bake date needed"} · Pickup {dateLabel(row.bake.day, shortDay)}</small>
              {row.bake.review ? <small className="warning">Review schedule</small> : row.batch?.status === "complete" && <small>Baked</small>}
            </span><ChevronRight size={17} aria-hidden="true" />
          </button></li>)}
        </ul> : <p className="muted">{plan.orders.length ? "Recipes still need to be assigned." : "No open confirmed orders."}</p>}
        {rows.length > 3 && <button className="today-text-link" onClick={() => exposeBakes(!allBakes)}>{allBakes ? "Show fewer bakes" : "See all bakes"}</button>}
      </section>
      <section className="overview-section pickup-section" aria-labelledby="pickup-list-title">
        <div className="overview-title"><h2 id="pickup-list-title"><CalendarDays aria-hidden="true" size={20} />Pickup schedule</h2>
          <button type="button" className="today-text-link" onClick={() => openOrders()}>Orders <ChevronRight size={15} aria-hidden="true" /></button></div>
        {rest.length ? <ul className={"overview-list" + (!pickupToday.length ? " has-phone-feature" : "")}>
          {renderPickups(rest.slice(0, allPickups ? undefined : 3))}
        </ul> : <p className="muted">{pickupToday.length ? "No later pickups." : "No pickups waiting."}</p>}
        {rest.length > 3 && <button className="today-text-link" onClick={() => exposePickups(!allPickups)}>{allPickups ? "Show fewer pickups" : "See all pickups"}</button>}
        {completed.length > 0 && <details className="overview-history"><summary>Completed pickups</summary><ul>
          {completed.map((order) => <li key={order.id}>{pickupLabel(order.pickup_at)} · {order.buyer}</li>)}
        </ul></details>}
      </section>
      <aside ref={detail} id="kitchen-detail" className="overview-detail" hidden={!selectedOrder && !selectedBake} aria-label="Selected details">
        <div className="overview-title"><h2>{selectedOrder ? "Pickup details" : "Bake details"}</h2>
          <button className="today-text-link" onClick={() => setSelection(null)} type="button">Close</button></div>
        {selectedOrder && <div className="stack compact">
          <div className="line"><strong>{selectedOrder.buyer}</strong><Status>{readiness(selectedOrder)}</Status></div>
          <p className="muted">{pickupLabel(selectedOrder.pickup_at)}</p>
          <ul>{itemText(selectedOrder).map(({ label, quantity }, index) => <li key={label + index}>{quantity} × {label}</li>)}</ul>
          {orderTools(selectedOrder)}
          <div className="actions">
            <Button tone="secondary" onClick={() => openOrders(selectedOrder.id)}>Open order</Button>
            {selectedOrder.status !== "held" && <Button disabled={busy} onClick={() => void markPickup(selectedOrder.id)}>Mark pickup complete</Button>}
          </div>
        </div>}
        {selectedBake && <div className="stack compact">
          <div className="line"><strong>{selectedBake.bake.name}</strong><span className="bake-amount">{selectedBake.count} {selectedBake.bake.unit}</span></div>
          <p>{selectedBake.batch ? "Bake " + dateLabel(selectedBake.batch.scheduled_on, shortDay) : "Bake date needed"} · Pickup {dateLabel(selectedBake.bake.day, shortDay)}</p>
          <div className="actions"><Button tone="secondary" onClick={() => showRecipe(selectedBake.bake.versionId)}>Recipe</Button>
            {selectedBake.batch && selectedBake.batch.status !== "complete" && !selectedBake.bake.review && <Button onClick={() =>
              startBake(selectedBake.bake.versionId, selectedBake.count, selectedBake.batch!.scheduled_on, selectedBake.batch!.id)}>
              {selectedBake.batch.status === "active" ? "Open bake" : "Start batch"}
            </Button>}
            {!openProduction && !selectedBake.batch && !selectedBake.bake.review && <Button disabled={selectedBake.count > 100000}
              onClick={() => startBake(selectedBake.bake.versionId, selectedBake.count, today)}>Start baking</Button>}
            {openProduction && <Button tone="ghost" onClick={() => openProduction(selectedBake.batch?.scheduled_on ?? selectedBake.bake.day, selectedBake.batch?.id)}>Production plan</Button>}
          </div>
        </div>}
      </aside>
    </div>
    <div className="kitchen-summaries">
      <button type="button" className="kitchen-summary" onClick={openShopping}>
        <ShoppingBag aria-hidden="true" size={20} /><strong>Shopping</strong>
        <span>{shortages ? shortages + " to buy" : plan.missing.length ? "Check recipes" : "Open list"}</span><ArrowRight aria-hidden="true" size={17} />
      </button>
      {attention > 0 && <details className="overview-attention"><summary className="kitchen-summary">
        <CircleAlert aria-hidden="true" size={20} /><strong>Needs attention</strong><span>{attention} {attention === 1 ? "item" : "items"}</span>
        <ChevronRight aria-hidden="true" size={17} />
      </summary><div className="stack compact">{review}</div></details>}
      {tools && <details className="overview-order-tools"><summary className="kitchen-summary">
        <Package aria-hidden="true" size={20} /><strong>Order tools</strong><ChevronRight aria-hidden="true" size={17} />
      </summary><div className="actions">{tools}</div></details>}
    </div>
    <details className="phone-pickups">
      <summary className="kitchen-summary"><CalendarDays aria-hidden="true" size={20} />
        <strong>See all pickups</strong><ChevronRight aria-hidden="true" size={17} />
      </summary>
      {rest.length > (pickupToday.length ? 0 : 1) && <ul className="overview-list">
        {renderPickups(rest.slice(pickupToday.length ? 0 : 1))}
      </ul>}
      {!pickupToday.length && !rest.length && <p className="muted">No pickups waiting.</p>}
      {completed.length > 0 && <details className="overview-history"><summary>Completed pickups</summary><ul>
        {completed.map((order) => <li key={order.id}>{pickupLabel(order.pickup_at)} · {order.buyer}</li>)}
      </ul></details>}
    </details>
  </section>;
}
