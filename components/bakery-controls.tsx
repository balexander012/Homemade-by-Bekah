"use client";

import { useState, type FormEvent } from "react";
import { easternInput, easternInstant, pickupLabel, type DashboardAction, type OrderingWindow, type PublicAvailability, type Variant } from "@/lib/bakery-orders";
import type { Library } from "@/lib/domain";
import { Button, Field } from "./ui";

type Save = (action: DashboardAction) => Promise<boolean>;
const emailLabel = {
  none: "No email requested", pending: "Email pending", sending: "Email sending", sent: "Email sent",
  failed: "Email failed. Ordering status is separate.", review: "Email outcome needs review", skipped: "Email skipped because orders were closed",
};

function WindowForm({ item, save, busy }: { item?: OrderingWindow; save: Save; busy: boolean }) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    try {
      const values = { label: String(input.get("label")), opensAt: easternInstant(String(input.get("opens"))),
        closesAt: easternInstant(String(input.get("closes"))) };
      const saved = await save(item ? { action: "edit_window", windowId: item.id, revision: item.revision, ...values }
        : { action: "create_window", ...values });
      if (saved && !item) form.reset();
    } catch (error) { form.querySelector("output")!.textContent = (error as Error).message; }
  }
  return <form onSubmit={submit} className="stack">
    <Field label="Window name"><input name="label" required maxLength={100} defaultValue={item?.label} /></Field>
    <div className="cols">
      <Field label="Orders open (Eastern)"><input type="datetime-local" name="opens" defaultValue={easternInput(item?.opens_at)} required /></Field>
      <Field label="Order cutoff (Eastern)"><input type="datetime-local" name="closes" defaultValue={easternInput(item?.closes_at)} required /></Field>
    </div>
    <output role="status" />
    <div><Button disabled={busy} type="submit">{item ? "Save window times" : "Create ordering window"}</Button></div>
  </form>;
}

function VariantForm({ item, window, save, busy, library }: {
  item?: Variant; window: OrderingWindow; save: Save; busy: boolean; library: Library;
}) {
  const [parts, setParts] = useState(item?.mapping?.parts ?? [{ versionId: "", units: 1 }]);
  const [packaging, setPackaging] = useState(item?.mapping?.packaging ?? [{ name: "", quantity: 1, unit: "each" }]);
  const options = library.versions.filter((version) => library.approvals[version.recipe_id] === version.id ||
    item?.mapping?.parts.some((part) => part.versionId === version.id));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    const recipes = parts.filter((part) => part.versionId);
    const supplies = packaging.filter((pack) => pack.name.trim());
    const didSave = await save({ action: "variant", windowId: window.id, revision: window.revision,
      variantId: item?.id ?? String(input.get("id")), label: String(input.get("label")),
      price: Math.round(Number(input.get("price")) * 100), capacity: Number(input.get("capacity")),
      mapping: recipes.length || supplies.length ? { parts: recipes, packaging: supplies } : null });
    if (didSave && !item) {
      form.reset(); setParts([{ versionId: "", units: 1 }]); setPackaging([{ name: "", quantity: 1, unit: "each" }]);
    }
  }
  return <form className="stack" onSubmit={submit}>
    <div className="cols">
      {!item && <Field label="Storefront item ID"><input name="id" required pattern="[a-z0-9][a-z0-9_\\-]{0,99}" /></Field>}
      <Field label="Item or flavor name"><input name="label" defaultValue={item?.label} required maxLength={100} /></Field>
      <Field label="Price per sales unit ($)"><input name="price" type="number" min=".01" max="10000" step=".01" defaultValue={item ? item.price / 100 : undefined} required /></Field>
      <Field label="Sales units available"><input name="capacity" type="number" min="0" max="10000" step="1" defaultValue={item?.capacity} required /></Field>
    </div>
    <fieldset className="stack"><legend>Recipes in one sales unit</legend>
      {parts.map((part, index) => <div className="cols" key={index}>
        <Field label={`Recipe ${index + 1}`}><select value={part.versionId}
          onChange={(event) => setParts(parts.map((row, at) => at === index ? { ...row, versionId: event.target.value } : row))}>
          <option value="">Choose an approved recipe</option>
          {options.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.document.name} · {recipe.document.yieldUnit}</option>)}
        </select></Field>
        <Field label="Bake units per sale"><input type="number" min="1" max="10000" required value={part.units}
          onChange={(event) => setParts(parts.map((row, at) => at === index ? { ...row, units: Number(event.target.value) } : row))} /></Field>
      </div>)}
      <div><Button tone="secondary" disabled={parts.length >= 20} onClick={() => setParts([...parts, { versionId: "", units: 1 }])}>Add another recipe</Button></div>
    </fieldset>
    <fieldset className="stack"><legend>Packaging per sales unit</legend>
      {packaging.map((pack, index) => <div className="cols" key={index}>
        <Field label="Packaging name"><input value={pack.name}
          onChange={(event) => setPackaging(packaging.map((row, at) => at === index ? { ...row, name: event.target.value } : row))} /></Field>
        <Field label="Pieces"><input type="number" min="1" max="10000" value={pack.quantity} required
          onChange={(event) => setPackaging(packaging.map((row, at) => at === index ? { ...row, quantity: Number(event.target.value) } : row))} /></Field>
      </div>)}
      <div><Button tone="secondary" disabled={packaging.length >= 10} onClick={() => setPackaging([...packaging, { name: "", quantity: 1, unit: "each" }])}>Add packaging</Button></div>
    </fieldset>
    <div><Button type="submit" disabled={busy}>{item ? "Save item" : "Add item"}</Button></div>
  </form>;
}

function SlotForm({ window, save, busy }: { window: OrderingWindow; save: Save; busy: boolean }) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    try {
      const saved = await save({ action: "slot", windowId: window.id, revision: window.revision,
        pickupAt: easternInstant(String(input.get("when"))), capacity: Number(input.get("capacity")) });
      if (saved) form.reset();
    } catch (error) { form.querySelector("output")!.textContent = (error as Error).message; }
  }
  return <form onSubmit={submit} className="stack">
    <div className="cols">
      <Field label="Pickup time (Eastern)"><input name="when" type="datetime-local" required /></Field>
      <Field label="Number of orders"><input name="capacity" type="number" min="0" max="1000" required /></Field>
    </div>
    <output role="status" /><div><Button type="submit" disabled={busy}>Save pickup slot</Button></div>
  </form>;
}

export function BakeryControls({ windows, availability, library, busy, save }: {
  windows: OrderingWindow[]; availability: PublicAvailability; library: Library; busy: boolean; save: Save;
}) {
  const [chosen, setChosen] = useState("");
  const selected = windows.find((item) => item.id === chosen) ?? windows.find((item) => item.state === "open") ?? windows[0];
  const identity = selected && { windowId: selected.id, revision: selected.revision };
  const publicWindow = availability.open && availability.id === selected?.id;
  return <section className="panel stack" aria-label="Storefront controls">
    <h2>Storefront controls</h2>
    {selected && identity && <>
      <Field label="Ordering window"><select value={selected.id} onChange={(event) => setChosen(event.target.value)}>
        {windows.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></Field>
      <p><strong>{selected.label}</strong> · {publicWindow ? "Availability feed open" : selected.state === "open" ? "Scheduled or past cutoff" : selected.state === "draft" ? "Draft" : "Ordering closed"}</p>
      <p>Cutoff {pickupLabel(selected.closes_at)} · {emailLabel[selected.email]}</p>
      <div className="actions">
        <Button disabled={busy || publicWindow} onClick={() => void save({ action: "open", ...identity })}>Open orders</Button>
        <Button disabled={busy || selected.state !== "open"} tone="secondary" onClick={() => void save({ action: "close", ...identity })}>Close orders</Button>
        <Button disabled={busy || ["pending", "sending", "sent", "review"].includes(selected.email)}
          tone="secondary" onClick={() => {
            if (confirm(`Open ${selected.label} and queue an email to subscribers?`)) void save({ action: "notify", ...identity });
          }}>Open &amp; notify</Button>
      </div>
      <details><summary>Window times</summary><WindowForm key={selected.id + selected.revision} item={selected} save={save} busy={busy} /></details>
      <details><summary>Items and flavors</summary>
        <div className="stack">
          {selected.variants.map((item) => <div key={item.id} className="panel stack">
            <div className="line"><strong>{item.label}</strong>
              <Button tone="secondary" disabled={busy} onClick={() => void save({ action: "availability", ...identity, variantId: item.id, soldOut: !item.sold_out })}>
                {item.sold_out ? "Reopen" : "Mark sold out"}
              </Button>
            </div>
            <small>{item.sold_out ? "Sold out for this window" : publicWindow && !availability.variants.find((entry) => entry.id === item.id)?.available ? "Out of capacity" : "Sales limit " + item.capacity}</small>
            <details><summary>Edit {item.label}</summary><VariantForm key={selected.revision} item={item} window={selected} save={save} busy={busy} library={library} /></details>
          </div>)}
          <details><summary>Add an item or flavor</summary><VariantForm key={selected.id} window={selected} save={save} busy={busy} library={library} /></details>
        </div>
      </details>
      <details><summary>Pickup slots</summary>
        <ul>{selected.slots.map((slot) => <li key={slot.pickup_at}>{pickupLabel(slot.pickup_at)} · {slot.capacity} orders</li>)}</ul>
        <SlotForm window={selected} save={save} busy={busy} />
      </details>
    </>}
    <details open={!selected}><summary>New ordering window</summary><WindowForm save={save} busy={busy} /></details>
  </section>;
}
