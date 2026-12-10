"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CalendarDays, ChefHat, ChevronRight, CircleAlert, Package, ShoppingBag } from "lucide-react";
import { addDays, dateLabel, easternDate, zone } from "@/lib/domain";
import { pickupLabel, remaining, type Dashboard, type Order, type productionPlan, type PublicAvailability, type SquareSyncStatus } from "@/lib/bakery-orders";
import type { OrderingDisplay } from "@/lib/ordering-display";
import { PickupTime } from "./notebook/pickup-time";
import { usdWhole } from "./notebook/charts";
import { StatStrip, StatusBanner, StatusDot } from "./notebook/primitives";
import { Button, Status } from "./ui";

type Plan = ReturnType<typeof productionPlan>;
const shortDay = { weekday: "short", month: "short", day: "numeric" } as const;
const until = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "numeric", minute: "2-digit" });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function bakeRows(plan: Plan) {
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
export type TodayBakeActivity = { title: string; recipe?: string; timer?: { label: string; clock: string }; resume: () => void };
export type TodayRevenue = { cents: number; partial: boolean };
export type TodayShopping = { count: number; by?: string; cents?: number; partial?: boolean };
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
  if (order.kitchen_state === "ready") return "Ready";
  if (order.kitchen_state === "preparing") return "Preparing";
  if (order.status === "refunded") return "Refund reviewed";
  return "Confirmed";
}

function PickupRow({ order, featured, selected, choose }: {
  order: Order; featured?: boolean; selected: boolean; choose: () => void;
}) {
  const pickupDay = easternDate(new Date(order.pickup_at));
  return <li className={featured ? "pickup-row pickup-featured" : "pickup-row"}>
    <button type="button" className="overview-row" onClick={choose} aria-expanded={selected} aria-controls="kitchen-detail">
      <span className="pickup-clock"><PickupTime dateTime={order.pickup_at} />
        <small title={dateLabel(pickupDay, shortDay)}>{dateLabel(pickupDay, { weekday: "short" })}</small></span>
      <span className="overview-copy">
        <strong>{order.buyer}</strong>
        <small>{itemText(order).map(({ label, quantity }) => quantity + " × " + label).join(", ")}</small>
        <Status>{readiness(order)}</Status>
      </span>
      <ChevronRight size={17} aria-hidden="true" />
    </button>
  </li>;
}

export function KitchenOverview({ today, data, availability, storefrontStatus, plan, sync, demo, busy, review, tools, initialOrder, activity, shopping, revenue, weekly, tasks,
  showRecipe, startBake, openOrders, openWebsite, openShopping, openProduction, markPickup, orderTools }: {
  weekly?: ReactNode; tasks?: { count: number; title: string; open: () => void };
  today: string; data: Dashboard; availability: PublicAvailability; storefrontStatus?: OrderingDisplay | null; plan: Plan; sync?: SquareSyncStatus;
  demo: boolean; busy: boolean; review: ReactNode; tools: ReactNode; initialOrder?: string | null; activity?: TodayBakeActivity; shopping?: TodayShopping; revenue?: TodayRevenue;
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
  const highPriority = new Set(pickupToday.map(({ id }) => id));
  const rest = plan.orders.filter(({ id }) => !highPriority.has(id));
  const completed = data.orders.filter((order) => !order.test && order.picked_up_at);
  const shortages = plan.shortages.filter(({ shortage }) => shortage?.gt(0)).length;
  const attention = plan.missing.length + plan.unresolved.length + plan.refundReview.length + (sync?.issues.length ?? 0)
    + (sync && (!sync.checkedThrough || Date.now() - Date.parse(sync.checkedThrough) > 20 * 60_000) ? 1 : 0);
  const confirmed = plan.orders.filter(({ status }) => status === "paid" || status === "refunded");
  const toBake = rows.filter(({ batch }) => batch?.status !== "complete").reduce((sum, row) => sum + row.count, 0);
  const unmappedQuantity = plan.unmapped.reduce((total, line) => total + line.quantity, 0);
  const sunday = new Date(today + "T12:00:00Z").getUTCDay();
  const endOfWeek = addDays(today, (7 - sunday) % 7);
  const weekPickups = plan.orders.filter(({ pickup_at }) => easternDate(new Date(pickup_at)) <= endOfWeek);
  const bakeGroups = new Map<string, BakeRow[]>();
  for (const row of rows.slice(0, allBakes ? undefined : 4)) {
    const key = row.batch?.scheduled_on ?? "";
    bakeGroups.set(key, [...(bakeGroups.get(key) ?? []), row]);
  }
  const shoppingLabel = shopping?.count
    ? [shopping.count + " to buy", shopping.cents != null ? (shopping.partial ? "Est. priced items " : "Est. ") + usd.format(shopping.cents / 100) : null,
      shopping.by ? "By " + dateLabel(shopping.by, shortDay) : null].filter(Boolean).join(" · ")
    : shopping?.partial || plan.missing.length ? "Review quantities" : shopping ? "No shortages found" : shortages ? shortages + " to buy" : "Open list";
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
      <StatusDot tone={cutoff ? "ready" : "muted"}>{ordering}</StatusDot>
      {cutoff && <span>Closes {until.format(new Date(cutoff))}</span>}
      {!demo && <button type="button" className="today-text-link" onClick={openWebsite}>Website <ChevronRight size={15} aria-hidden="true" /></button>}
    </div>
    <StatStrip items={[
      { label: "Orders", value: confirmed.length },
      { label: "Sales", value: revenue ? <span title={usd.format(revenue.cents / 100)}>{revenue.partial ? "≈" : ""}{usdWhole(revenue.cents / 100)}</span> : "—" },
      { label: "To bake", value: toBake || (unmappedQuantity ? "—" : 0) },
      { label: "Pickups", value: weekPickups.length },
    ]} />
    {activity && <StatusBanner title={activity.title} subtitle={activity.timer?.label ?? activity.recipe}
      timer={activity.timer?.clock} onClick={activity.resume} />}
    {weekly}
    {pickupToday.length > 0 && <section className="featured-pickups" aria-labelledby="today-pickup-title">
      <h2 id="today-pickup-title">Picking up today</h2>
      <ul className="overview-list">{renderPickups(pickupToday, true)}</ul>
    </section>}
    <div className={"kitchen-columns" + (selectedOrder || selectedBake ? " with-detail" : "")}>
      <section className="overview-section" aria-labelledby="bake-list-title">
        <div className="overview-title"><h2 id="bake-list-title"><ChefHat aria-hidden="true" size={20} />What to bake</h2>
          {openProduction && <button type="button" className="today-text-link" onClick={() => openProduction(today)}>Plan <ChevronRight size={15} aria-hidden="true" /></button>}</div>
        {rows.length ? [...bakeGroups].map(([day, group]) => {
          const sharedPickup = group.every((row) => row.bake.day === group[0].bake.day) ? group[0].bake.day : undefined;
          return <section className="bake-date-group" key={day}>
          <h3>{day ? day === today ? "Bake today" : "Bake " + dateLabel(day, shortDay) : "Bake date needed"}
            {sharedPickup && <small>Pickup {dateLabel(sharedPickup, shortDay)}</small>}</h3>
          <ul className="overview-list">{group.map((row) => <li key={bakeKey(row)}>
            <button type="button" className="overview-row today-bake-row" aria-controls="kitchen-detail"
              aria-expanded={Boolean(selectedBake && bakeKey(selectedBake) === bakeKey(row))}
              onClick={() => setSelection({ kind: "bake", key: bakeKey(row) })}>
              <span className="overview-copy"><strong>{row.bake.name}</strong>
                {!sharedPickup && <small>Pickup {dateLabel(row.bake.day, shortDay)}</small>}
                {row.bake.review ? <small className="warning">Review schedule</small> : row.batch?.status === "complete" && <small>Baked</small>}
              </span><span className="bake-amount">{row.count}<small>{row.bake.unit}</small></span>
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          </li>)}</ul>
        </section>;
        }) : !plan.unmapped.length && <p className="muted">{plan.orders.length ? "No batches left to plan." : "No open confirmed orders."}</p>}
        {plan.unmapped.length > 0 && <section className="bake-date-group" aria-label="Orders awaiting recipes">
          <h3>Recipe needed <small>{unmappedQuantity} ordered {unmappedQuantity === 1 ? "item" : "items"}</small></h3>
          <ul className="overview-list">{plan.unmapped.slice(0, allBakes ? undefined : 4).map((line) => <li key={line.orderId + "/" + line.lineId}>
            <button className="overview-row today-bake-row" type="button" aria-controls="kitchen-detail"
              aria-expanded={selectedOrder?.id === line.orderId} onClick={() => setSelection({ kind: "order", id: line.orderId })}>
              <span className="overview-copy"><strong>{line.label}</strong><small>Pickup {dateLabel(line.day, shortDay)} · Review recipe</small></span>
              <span className="bake-amount">{line.quantity}</span><ChevronRight size={17} aria-hidden="true" />
            </button>
          </li>)}</ul>
        </section>}
        {(rows.length > 4 || plan.unmapped.length > 4) && <button className="today-text-link" onClick={() => exposeBakes(!allBakes)}>{allBakes ? "Show fewer bakes" : "See all bakes"}</button>}
      </section>
      <section className="overview-section pickup-section" aria-labelledby="pickup-list-title">
        <div className="overview-title"><h2 id="pickup-list-title"><CalendarDays aria-hidden="true" size={20} />Pickups</h2>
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
        <ShoppingBag aria-hidden="true" size={20} /><strong>Shopping list</strong>
        <span>{shoppingLabel}</span><ArrowRight aria-hidden="true" size={17} />
      </button>
      {tasks && tasks.count > 0 && <button className="kitchen-summary" type="button" onClick={tasks.open}>
        <CalendarDays size={20} aria-hidden="true" /><strong>To do</strong><span>{tasks.title} · {tasks.count} open</span><ChevronRight size={17} aria-hidden="true" />
      </button>}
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
