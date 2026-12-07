"use client";

import { useRef, useState, type FormEvent } from "react";
import { easternInput, easternInstant } from "@/lib/bakery-orders";
import { manualChannels, manualOrderAction, moneyCents, type ManualOrderAction, type OrderHistoryDetail } from "@/lib/bakery-order-history";
import { Button, Field, message } from "./ui";

function text(data: FormData, field: string) {
  return String(data.get(field) ?? "").trim();
}

function submittedOrder(data: FormData, items: string[], id: string) {
  const result = manualOrderAction.safeParse({
    action: "create_manual", id, channel: text(data, "channel"), buyer: text(data, "buyer"),
    confirmed: data.has("confirmed"),
    email: text(data, "email") || undefined, phone: text(data, "phone") || undefined,
    placedAt: easternInstant(text(data, "placedAt")), pickup: easternInstant(text(data, "pickup")),
    instructions: text(data, "instructions") || undefined, note: text(data, "note") || undefined,
    discountCents: moneyCents(text(data, "discount") || "0"),
    taxCents: text(data, "tax") ? moneyCents(text(data, "tax")) : undefined,
    tipCents: moneyCents(text(data, "tip") || "0"),
    items: items.map((item) => ({
      label: text(data, "label-" + item), quantity: Number(text(data, "quantity-" + item)),
      unitCents: moneyCents(text(data, "price-" + item)),
    })),
  });
  if (!result.success) throw new Error("Check the order dates, items, prices and contact details.");
  return result.data;
}

const moneyInput = { inputMode: "decimal", pattern: "[0-9]{1,7}([.][0-9]{1,2})?", placeholder: "0.00" } as const;

export function ManualOrderForm({ save, back }: { save: (action: ManualOrderAction) => Promise<void>; back: () => void }) {
  const [items, setItems] = useState(["first"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const savedReference = useRef<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      savedReference.current ??= crypto.randomUUID();
      await save(submittedOrder(data, items, savedReference.current));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  return <form className="panel stack" onSubmit={submit} aria-labelledby="manual-order-title">
    <div className="heading"><h2 id="manual-order-title">Add manual order</h2>
      <Button tone="secondary" disabled={busy} onClick={back}>Back to orders</Button></div>
    {error && <p role="alert" className="notice error">{error}</p>}
    <div className="cols">
      <Field label="Customer name"><input name="buyer" required maxLength={120} autoComplete="off" /></Field>
      <Field label="Order came from"><select name="channel" defaultValue="text">{manualChannels.map(([value, label]) =>
        <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="Customer email (optional)"><input name="email" type="email" maxLength={254} autoComplete="off" /></Field>
      <Field label="Customer phone (optional)"><input name="phone" type="tel" maxLength={40} autoComplete="off" /></Field>
      <Field label="Order placed (Eastern)"><input name="placedAt" type="datetime-local" defaultValue={easternInput(new Date().toISOString())} required /></Field>
      <Field label="Pickup (Eastern)"><input name="pickup" type="datetime-local" required /></Field>
    </div>
    {items.map((item, index) => <fieldset key={item} className="stack">
      <legend>Item {index + 1}</legend>
      <div className="cols">
        <Field label="Product and flavors"><input name={"label-" + item} required maxLength={100} placeholder="Include exact flavor quantities for a mixed box" /></Field>
        <Field label="Quantity sold"><input name={"quantity-" + item} type="number" min={1} max={1000} defaultValue={1} required /></Field>
        <Field label="Unit price"><input name={"price-" + item} {...moneyInput} required /></Field>
      </div>
      {items.length > 1 && <div><Button tone="secondary" disabled={busy} onClick={() => setItems(items.filter((key) => key !== item))}>Remove item {index + 1}</Button></div>}
    </fieldset>)}
    <div><Button tone="secondary" disabled={busy || items.length >= 50} onClick={() => setItems([...items, crypto.randomUUID()])}>Add item</Button></div>
    <div className="cols">
      <Field label="Order discount"><input name="discount" {...moneyInput} /></Field>
      <Field label="Tax collected (if known)"><input name="tax" {...moneyInput} /></Field>
      <Field label="Tip"><input name="tip" {...moneyInput} /></Field>
      <Field label="Pickup instructions (optional)"><textarea name="instructions" maxLength={500} /></Field>
      <Field label="Internal note (optional)"><textarea name="note" maxLength={500} /></Field>
    </div>
    <label><input name="confirmed" type="checkbox" /> Confirm this order for production.</label>
    <div><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save manual order"}</Button></div>
  </form>;
}

export function ManualOrderActions({ order, save }: { order: OrderHistoryDetail; save: (action: ManualOrderAction) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [method, setMethod] = useState<"cash" | "external">("cash");
  if (!order.manual || order.cancelled_at || order.picked_up_at) return null;

  async function submit(event: FormEvent<HTMLFormElement>, action: "record_payment" | "confirm" | "reschedule" | "cancel") {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const common = { id: order.id, revision: order.kitchen_revision };
    setBusy(true);
    setError("");
    try {
      if (action === "record_payment") {
        const amount = moneyCents(text(data, "amount"));
        if (amount !== order.total) throw new Error("The received amount must match this order total.");
        await save({ ...common, action, method, amount, reference: text(data, "reference") || undefined,
          receivedAt: easternInstant(text(data, "receivedAt")) });
      } else if (action === "confirm") {
        await save({ ...common, action });
      } else if (action === "reschedule") {
        await save({ ...common, action, pickup: easternInstant(text(data, "pickup")) });
      } else {
        await save({ ...common, action, reason: text(data, "reason") });
      }
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  return <div className="stack">
    {error && <p role="alert" className="notice error">{error}</p>}
    {order.status === "held" && !order.manual_confirmed_at && <form onSubmit={(event) => void submit(event, "confirm")}>
      <Button type="submit" disabled={busy}>Confirm for production</Button>
    </form>}
    {order.status === "held" && <details>
      <summary>Record payment received</summary>
      <form className="stack" onSubmit={(event) => void submit(event, "record_payment")}>
        <div className="cols">
          <Field label="Payment method"><select value={method} onChange={(event) => setMethod(event.target.value === "external" ? "external" : "cash")}>
            <option value="cash">Cash</option><option value="external">External payment</option>
          </select></Field>
          <Field label="Amount received"><input name="amount" {...moneyInput} required /></Field>
          <Field label="Payment received (Eastern)"><input name="receivedAt" type="datetime-local" defaultValue={easternInput(new Date().toISOString())} required /></Field>
          <Field label={method === "external" ? "External payment reference" : "Receipt reference (optional)"}>
            <input name="reference" required={method === "external"} maxLength={100} /></Field>
        </div>
        <label><input type="checkbox" required /> I verified that this payment was received.</label>
        <div><Button type="submit" disabled={busy}>Record payment</Button></div>
      </form>
    </details>}
    <details>
      <summary>Reschedule pickup</summary>
      <form className="stack" onSubmit={(event) => void submit(event, "reschedule")}>
        <Field label="New pickup time (Eastern)"><input name="pickup" type="datetime-local" defaultValue={easternInput(order.pickup_at)} required /></Field>
        <div><Button type="submit" disabled={busy}>Save pickup time</Button></div>
      </form>
    </details>
    <details>
      <summary>Cancel pickup</summary>
      <form className="stack" onSubmit={(event) => void submit(event, "cancel")}>
        <Field label="Cancellation reason"><textarea name="reason" minLength={3} maxLength={240} required /></Field>
        <label><input type="checkbox" required /> I confirmed this pickup should be canceled.</label>
        <p>Record any refund separately.</p>
        <div><Button tone="secondary" type="submit" disabled={busy}>Cancel pickup</Button></div>
      </form>
    </details>
  </div>;
}
