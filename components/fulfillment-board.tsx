import { ChevronRight } from "lucide-react";
import { pickupLabel, remaining, type Order } from "@/lib/bakery-orders";
import { Status } from "./ui";

type FulfillmentOrder = Order & { kitchen_state?: string; square_fulfillment_state?: string | null };
type Stage = "Confirmed" | "Preparing" | "Ready" | "Completed" | "Needs review" | "Canceled";
const stages: Stage[] = ["Confirmed", "Preparing", "Ready", "Completed", "Needs review", "Canceled"];

function stageFor(order: FulfillmentOrder): Stage {
  if (order.picked_up_at) return "Completed";
  if (order.status === "paying" || order.refund > order.refund_reviewed) return "Needs review";
  if (order.cancelled_at || order.status === "cancelled") return "Canceled";
  if (order.kitchen_state === "ready" || order.square_fulfillment_state === "PREPARED") return "Ready";
  if (order.kitchen_state === "preparing") return "Preparing";
  if (order.status === "held" && !order.manual_confirmed_at) return "Needs review";
  return "Confirmed";
}

function payment(order: FulfillmentOrder) {
  return order.status === "held" ? "Payment due" : order.status === "paying" ? "Payment pending"
    : order.status === "refunded" || order.refund > 0 ? "Refund recorded" : order.status === "paid" ? "Paid" : "Canceled";
}

export function FulfillmentBoard({ orders, busy, choose }: {
  orders: FulfillmentOrder[]; busy?: boolean; choose: (id: string, button: HTMLButtonElement) => void;
}) {
  const sorted = orders.filter((order) => !order.test).sort((a, b) => a.pickup_at.localeCompare(b.pickup_at) || a.id.localeCompare(b.id));
  const upcoming = sorted.filter((order) => !order.cancelled_at && order.status !== "cancelled" && !order.picked_up_at).slice(0, 4);
  return <div className="fulfillment-layout">
    {upcoming.length > 0 && <section className="board-pickups" aria-label="Chronological pickups">
      <h3>Next pickups in view</h3>
      <ol>{upcoming.map((order) => <li key={order.id}><button disabled={busy} type="button"
        onClick={(event) => choose(order.id, event.currentTarget)}>
        <span><time dateTime={order.pickup_at}>{pickupLabel(order.pickup_at)}</time><strong>{order.buyer}</strong></span>
        <ChevronRight aria-hidden="true" size={16} />
      </button></li>)}</ol>
    </section>}
    <div className="fulfillment-board" aria-label="Fulfillment board">
      {stages.map((stage) => {
        const rows = sorted.filter((order) => stageFor(order) === stage);
        if ((stage === "Needs review" || stage === "Canceled") && !rows.length) return null;
        return <section className="fulfillment-lane" key={stage} data-stage={stage.toLowerCase()}>
          <h3><span>{stage}</span><strong>{rows.length}</strong></h3>
          {rows.length ? <ul>{rows.map((order) => <li key={order.id}>
            <button type="button" disabled={busy} aria-label={`View order for ${order.buyer}`}
              onClick={(event) => choose(order.id, event.currentTarget)}>
              <time dateTime={order.pickup_at}>{pickupLabel(order.pickup_at)}</time>
              <strong>{order.buyer}</strong>
              <small>{order.items.map((line) => ({ line, quantity: remaining(order, line) }))
                .filter(({ quantity }) => quantity > 0).map(({ line, quantity }) => quantity + " × " + line.label).join(", ")}</small>
              <Status>{payment(order)}</Status>
            </button>
          </li>)}</ul> : <p className="muted">No matching orders.</p>}
        </section>;
      })}
    </div>

  </div>;
}
