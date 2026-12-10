"use client";

import { Package } from "lucide-react";
import { useState, type FormEvent } from "react";
import { easternInput, easternInstant, pickupLabel, type CatalogProductionProfile, type CheckoutCatalogItem, type DashboardAction, type OrderingWindow, type PublicAvailability, type ScheduledWindowEmail, type Variant } from "@/lib/bakery-orders";
import type { Library } from "@/lib/domain";
import { CatalogProductionForm } from "./bakery-catalog-production";
import { storefrontProductImage } from "@/lib/storefront-product-images";
import { Card, SectionLabel, Switch } from "./notebook/primitives";
import { Button, Field, message } from "./ui";
import styles from "./bakery-operations.module.css";

type Save = (action: DashboardAction) => Promise<boolean>;
const emailLabel = {
  none: "No email requested", pending: "Scheduled", sending: "Sending", sent: "Sent",
  failed: "Needs attention", review: "Needs attention", skipped: "Skipped after closing",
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

export function BakeryControls({ windows, availability, storefrontStatus, library, busy, save, catalog, catalogProduction, canScheduleSms, scheduledEmail, canManageOrdering = true, canSendOrderEmail = true, canManageProductPhotos = false, preview = false }: {
  preview?: boolean; canManageOrdering?: boolean; canSendOrderEmail?: boolean; canManageProductPhotos?: boolean;
  catalog?: CheckoutCatalogItem[] | null; catalogProduction?: CatalogProductionProfile[] | null; canScheduleSms?: boolean; scheduledEmail?: ScheduledWindowEmail[] | null;
  storefrontStatus?: import("@/lib/ordering-display").OrderingDisplay | null;
  windows: OrderingWindow[]; availability: PublicAvailability; library: Library; busy: boolean; save: Save;
}) {
  const [chosen, setChosen] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogScope, setCatalogScope] = useState("all");
  const catalogVisible = catalog?.filter((item) => item.label.toLowerCase().includes(catalogQuery.trim().toLowerCase()) &&
    (catalogScope === "all" || item.active === (catalogScope === "active")));
  const selected = windows.find((item) => item.id === chosen) ?? windows.find((item) => item.state === "open") ?? windows[0];
  const identity = selected && { windowId: selected.id, revision: selected.revision };
  const publicWindow = availability.open && availability.id === selected?.id;
  const readOnlyStatus = canManageOrdering ? null : storefrontStatus;
  const orderingOpen = readOnlyStatus?.status === "open" || availability.open;
  const publicCutoff = readOnlyStatus?.closesAt ?? availability.closesAt;
  const upcoming = windows.filter((item) => item.state === "open" && Date.parse(item.opens_at) > Date.now())
    .sort((a, b) => a.opens_at.localeCompare(b.opens_at))[0];
  const announcements = scheduledEmail?.filter((entry) => entry.window === selected?.id) ?? [];
  const alertStatus = (state: string) => emailLabel[state as keyof typeof emailLabel] ?? ("delivered" === state ? "Delivered" : "Needs attention");

  return <section className="stack" aria-label="Storefront controls">
    <Card className={`nb-ordering-card ${orderingOpen ? "is-open" : ""}`}>
      <div><h2>{orderingOpen ? "Ordering is open" : readOnlyStatus?.status === "full" ? "Pickup slots are full"
        : !canManageOrdering && !preview && !readOnlyStatus ? "Website status unavailable" : "Ordering is closed"}</h2>
        {orderingOpen && publicCutoff && <p>Closes {pickupLabel(publicCutoff)}</p>}
        {!availability.open && upcoming && <p>Opens {pickupLabel(upcoming.opens_at)}</p>}
        {availability.open && <p>{availability.variants.filter((item) => item.available).length} products available · {availability.slots.length} pickup times</p>}
        {!canManageOrdering && !preview && <p>The website manages live ordering. Draft windows stay in the kitchen.</p>}
      </div>
      <Switch label="Website ordering" checked={orderingOpen} disabled={busy || !canManageOrdering || !identity}
        onChange={(open) => {
          if (identity && confirm(open ? "Open ordering according to the scheduled times?" : "Close ordering for this window?"))
            void save({ action: open ? "open" : "close", ...identity });
        }} />
    </Card>
    <div className="nb-website-columns">
      <section><SectionLabel>On the menu</SectionLabel>
        {catalog?.length ? catalog.map((item) => <div className="nb-setting-row" key={item.id}>
          <span><strong>{item.label}</strong><small>{(() => {
            const variant = selected?.variants.find(({ id }) => id === item.id);
            return variant ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(variant.price / 100) : undefined;
          })()}</small></span><Switch label={`Show ${item.label}`} checked={item.active} disabled={busy || preview || !canManageOrdering}
            onChange={(active) => {
              if (active || confirm(`Hide ${item.label} from the menu?`)) void save({
                action: "checkout_catalog", revision: item.revision, id: item.id, label: item.label, variationId: item.square_variation_id,
                size: item.selection_size, flavors: item.flavors, active,
              });
            }} /></div>) :
          <p className="muted">No menu products available here.</p>}</section>
      <div className="stack"><section><SectionLabel pickup>Pickup windows</SectionLabel>
        {availability.slots.length ? <ul className="nb-website-list">{availability.slots.map((slot) => <li key={slot}>{pickupLabel(slot)}</li>)}</ul> : <p className="muted">No pickup times currently offered.</p>}</section>
        <section><SectionLabel>Customer emails</SectionLabel>
          {announcements.length ? <ul className="nb-website-list">{announcements.map((entry) => <li key={entry.kind}>{entry.kind === "orders_open" ? "Ordering is open" : "Last call"} · {alertStatus(entry.state)}</li>)}</ul> :
            <p className="muted">No scheduled emails for this window.</p>}</section></div>
    </div>
    {selected && identity && <>
      <Field label="Ordering window"><select value={selected.id} onChange={(event) => setChosen(event.target.value)}>
        {windows.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></Field>
      <dl className={styles.inlineMetrics}>
        <div><dt>Opens</dt><dd>{pickupLabel(selected.opens_at)}</dd></div>
        <div><dt>Closes</dt><dd>{pickupLabel(selected.closes_at)}</dd></div>
        <div><dt>Window status</dt><dd>{publicWindow ? "Open" : selected.state === "open" ? "Scheduled or past cutoff" : selected.state === "draft" ? "Draft" : "Closed"}</dd></div>
      </dl>
      {canManageOrdering && <div className="actions">
        {selected.state === "open"
          ? <Button disabled={busy} tone="secondary" onClick={() => {
              if (confirm(`Close ordering for ${selected.label}?`)) void save({ action: "close", ...identity });
            }}>Close orders</Button>
          : <Button disabled={busy} onClick={() => {
              if (confirm(`Open ${selected.label} according to its scheduled times?`)) void save({ action: "open", ...identity });
            }}>Open orders</Button>}
      </div>}
      {(canSendOrderEmail || canScheduleSms) && <details className={styles.disclosure}>
        <summary>Customer announcements</summary>
        <p>Opening email · {emailLabel[selected.email]}</p>
        {announcements.length > 0 && <ul className={styles.dividedList}>
          {announcements.map((entry) => <li key={entry.kind} className={styles.itemDetail}>
            <strong>{entry.kind === "orders_open" ? "Opening email" : "Closing email"}</strong>
            <small>{pickupLabel(entry.sendAt)} · {alertStatus(entry.state)}</small>
          </li>)}
        </ul>}
        {canManageOrdering && canSendOrderEmail && <div><Button tone="secondary"
          disabled={busy || ["pending", "sending", "sent", "review"].includes(selected.email)}
          onClick={() => {
            if (confirm(`Open ${selected.label} and queue an email to subscribers?`)) void save({ action: "notify", ...identity });
          }}>Open &amp; notify</Button></div>}
      {scheduledEmail && selected.state === "open" && <details><summary>Schedule an order email</summary>
        <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const kind = data.get("kind") === "orders_closing" ? "orders_closing" : "orders_open";
          try {
            const at = easternInstant(String(data.get("at")));
            if (confirm("Schedule this email for customers who confirmed order alerts?"))
              void save({ action: "schedule_window_email", windowId: selected.id, kind, at });
          } catch (error) { event.currentTarget.querySelector("output")!.textContent = message(error); }
        }}>
          <div className="cols">
            <Field label="Email announcement"><select name="kind"><option value="orders_open">Orders open</option><option value="orders_closing">Orders closing</option></select></Field>
            <Field label="Send date and time in Eastern time"><input name="at" type="datetime-local"
              min={easternInput(selected.opens_at)} max={easternInput(selected.closes_at)} required /></Field>
          </div>
          <output role="status" />
          <div><Button tone="secondary" type="submit" disabled={busy}>Schedule email</Button></div>
        </form>
      </details>}
      {canScheduleSms && selected.state === "open" && <details><summary>Schedule a text announcement</summary>
        <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const kind = data.get("kind") === "closing" ? "closing" : "open";
          try {
            const at = easternInstant(String(data.get("at")));
            if (confirm("Schedule this text for customers who confirmed SMS alerts?"))
              void save({ action: "schedule_window_sms", windowId: selected.id, kind, at });
          } catch (error) { event.currentTarget.querySelector("output")!.textContent = message(error); }
        }}>
          <div className="cols">
            <Field label="Text announcement"><select name="kind"><option value="open">Orders open</option><option value="closing">Orders closing</option></select></Field>
            <Field label="Send date and time in Eastern time"><input name="at" type="datetime-local"
              min={easternInput(selected.opens_at)} max={easternInput(selected.closes_at)} required /></Field>
          </div>
          <output role="status" />
          <div><Button tone="secondary" type="submit" disabled={busy}>Schedule text</Button></div>
        </form>
      </details>}
      </details>}
      {!canSendOrderEmail && !canScheduleSms && <p className="muted">Customer announcements are unavailable.</p>}
      <details className={styles.disclosure}><summary>Window times</summary><WindowForm key={selected.id + selected.revision} item={selected} save={save} busy={busy} /></details>
      <details className={styles.disclosure}><summary>Items and flavors</summary>
        <div className="stack">
          {selected.variants.map((item) => <div key={item.id} className={`stack compact ${styles.listLine}`}>
            <div className="line"><strong>{item.label}</strong>
              <Button tone="secondary" disabled={busy} onClick={() => {
                if (!publicWindow || confirm(item.sold_out
                  ? `Make ${item.label} available for this ordering window?` : `Mark ${item.label} sold out for this ordering window?`))
                  void save({ action: "availability", ...identity, variantId: item.id, soldOut: !item.sold_out });
              }}>
                {item.sold_out ? "Reopen" : "Mark sold out"}
              </Button>
            </div>
            <small>{item.sold_out ? "Sold out for this window" : publicWindow && !availability.variants.find((entry) => entry.id === item.id)?.available ? "Out of capacity" : "Sales limit " + item.capacity}</small>
            <details><summary>Edit {item.label}</summary><VariantForm key={selected.revision} item={item} window={selected} save={save} busy={busy} library={library} /></details>
          </div>)}
          <details><summary>Add an item or flavor</summary><VariantForm key={selected.id} window={selected} save={save} busy={busy} library={library} /></details>
        </div>
      </details>
      <details className={styles.disclosure}><summary>Pickup slots</summary>
        <ul>{selected.slots.map((slot) => <li key={slot.pickup_at}>{pickupLabel(slot.pickup_at)} · {slot.capacity} orders</li>)}</ul>
        <SlotForm window={selected} save={save} busy={busy} />
      </details>
    </>}
    {catalog && <details className={styles.disclosure} open={preview || undefined}><summary>Checkout products</summary>
      <div className="website-catalog-search">
        <Field label="Find a checkout product"><input type="search" value={catalogQuery} onChange={(event) => setCatalogQuery(event.target.value)} /></Field>
        <Field label="Availability"><select value={catalogScope} onChange={(event) => setCatalogScope(event.target.value)}>
          <option value="all">All products</option><option value="active">Active</option><option value="inactive">Inactive</option>
        </select></Field>
      </div>
      {!catalogVisible?.length && <p className="muted">No checkout products match these filters.</p>}
      <div className="website-product-grid">{catalogVisible?.map((item) => {
        const profile = catalogProduction?.find((value) => value.catalog_id === item.id);
        const photo = storefrontProductImage(item.id);
        return <details className="website-product-record" key={item.id + item.revision}>
          <summary>{photo ? <img src={photo} alt="" loading="lazy" /> : <Package size={22} aria-hidden="true" />}<span><strong>{item.label}</strong><small>{item.active ? "Active" : "Inactive"}</small></span></summary>
          {preview && <p className="muted">Preview listing</p>}
          {canManageProductPhotos && item.active && <p><a href={`/photos?product=${encodeURIComponent(item.id)}`}>Product photos</a></p>}
          {!preview && <CatalogVariantForm item={item} busy={busy} save={save} />}
          {catalogProduction && <details>
            <summary>Production recipes and packaging</summary>
            <CatalogProductionForm key={profile?.revision ?? -1} item={item} profile={profile} library={library} busy={busy} save={save} />
          </details>}
        </details>;
      })}</div>
      {!preview && <details><summary>Add a checkout product</summary><CatalogVariantForm busy={busy} save={save} /></details>}
    </details>}
    {!preview && <details className={styles.disclosure} open={!selected}><summary>New ordering window</summary><WindowForm save={save} busy={busy} /></details>}
  </section>;
}

function CatalogVariantForm({ item, busy, save }: { item?: CheckoutCatalogItem; busy: boolean; save: Save }) {
  const [flavorCount, setFlavorCount] = useState(Object.keys(item?.flavors ?? {}).length);
  const initialFlavors = Object.entries(item?.flavors ?? {});
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const flavors = Object.fromEntries(Array.from({ length: flavorCount }, (_, index) =>
      [String(fields.get("flavor-slug-" + index)).trim(), String(fields.get("flavor-label-" + index)).trim()]));
    void save({ action: "checkout_catalog", revision: item?.revision ?? -1,
      id: item?.id ?? String(fields.get("id")), label: String(fields.get("label")), variationId: String(fields.get("variationId")),
      size: Number(fields.get("size")), flavors, active: fields.has("active"),
    });
  }
  return <form className="stack" onSubmit={submit}>
    <div className="cols">
      <Field label="Storefront product ID"><input name="id" defaultValue={item?.id} readOnly={Boolean(item)} pattern="[a-z0-9][a-z0-9_-]{0,99}" required /></Field>
      <Field label="Name customers see"><input name="label" defaultValue={item?.label} maxLength={100} required /></Field>
      <Field label="Square variation ID"><input name="variationId" defaultValue={item?.square_variation_id} maxLength={100} required /></Field>
      <Field label="Pieces to choose (0 for a standard item)"><input name="size" type="number"
        defaultValue={item?.selection_size ?? 0} min="0" max="100" required /></Field>
    </div>
    {Array.from({ length: flavorCount }, (_, index) => <div className="cols" key={index}>
      <Field label={`Flavor ID ${index + 1}`}><input name={`flavor-slug-${index}`} defaultValue={initialFlavors[index]?.[0]}
        pattern="[a-z0-9][a-z0-9_-]{0,99}" required /></Field>
      <Field label={`Flavor name ${index + 1}`}><input name={`flavor-label-${index}`} defaultValue={initialFlavors[index]?.[1]} maxLength={100} required /></Field>
    </div>)}
    <label className="line"><input name="active" type="checkbox" defaultChecked={item?.active ?? false} />Available for configured windows</label>
    <div className="actions">
      <Button tone="secondary" disabled={busy || flavorCount >= 20} onClick={() => setFlavorCount(flavorCount + 1)}>Add flavor choice</Button>
      {flavorCount > 0 && <Button tone="secondary" disabled={busy} onClick={() => setFlavorCount(flavorCount - 1)}>Remove last choice</Button>}
      <Button type="submit" disabled={busy}>Save product</Button>
    </div>
  </form>;
}
