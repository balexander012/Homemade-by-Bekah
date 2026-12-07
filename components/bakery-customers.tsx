"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bakeryRequest } from "@/lib/bakery-client";
import { pickupLabel } from "@/lib/bakery-orders";
import { type CustomerProfile, type CustomerRow } from "@/lib/bakery-customers";
import { Button, Field, message } from "./ui";

export function BakeryCustomers({ client, workspace, order, showOrder, back }: {
  client: SupabaseClient | null; workspace: string; order?: string; showOrder: (id: string) => void; back: () => void;
}) {
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [filter, setFilter] = useState({ query: "", page: 0 });
  const [more, setMore] = useState(false);
  const [linked, setLinked] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const request = useCallback(<T,>(query: Record<string, string>, body?: object, signal?: AbortSignal) =>
    bakeryRequest<T>(client, workspace, "customers?" + new URLSearchParams(query), body, signal), [client, workspace]);

  useEffect(() => {
    if (!order) return;
    const abort = new AbortController();
    setBusy(true);
    void request<{ customer: CustomerProfile | null }>({ order }, undefined, abort.signal)
      .then(({ customer }) => { setLinked(Boolean(customer)); setProfile(customer); })
      .catch((failure: unknown) => { if (!abort.signal.aborted) setError(message(failure)); })
      .finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [order, request]);

  useEffect(() => {
    const abort = new AbortController();
    void request<{ customers: CustomerRow[]; more: boolean }>({ query: filter.query, page: String(filter.page) }, undefined, abort.signal)
      .then((result) => { setCustomers(result.customers); setMore(result.more); })
      .catch((failure: unknown) => { if (!abort.signal.aborted) setError(message(failure)); });
    return () => abort.abort();
  }, [filter, request]);

  async function select(id: string) {
    const { customer } = await request<{ customer: CustomerProfile | null }>({ id });
    if (!customer) throw new Error("This customer record is unavailable.");
    setProfile(customer);
  }

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  async function link(customer?: string) {
    await perform(async () => {
      const { id } = await request<{ id: string }>({}, { action: "link_order", order, customer });
      setLinked(true);
      await select(id);
    });
  }

  async function update(event: FormEvent<HTMLFormElement>, current: CustomerProfile) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? "").trim() || undefined;
    await perform(async () => {
      await request({}, { action: "update", id: current.id, revision: current.revision,
        name: field("name"), email: field("email"), phone: field("phone"), note: field("note") });
      await select(current.id);
      setFilter({ ...filter });
    });
  }

  return <section className="panel stack" aria-labelledby="customer-title">
    <div className="heading"><h2 id="customer-title">{order && !linked ? "Link customer to order" : "Customers"}</h2>
      <Button tone="secondary" onClick={back}>Back to order{order ? "" : "s"}</Button></div>
    {error && <p role="alert" className="notice error">{error}</p>}
    {profile ? <>
      <div className="heading"><h3>{profile.name}</h3><Button tone="secondary" onClick={() => setProfile(null)}>Search customers</Button></div>
      {order && !linked && <div><Button disabled={busy} onClick={() => void link(profile.id)}>Link this customer</Button></div>}
      {profile.square_id && <p>Square customer reference {profile.square_id}</p>}
      <p>{profile.upcoming} upcoming · {profile.completed} completed</p>
      <p>Email alerts {profile.emailConsent ?? "no consent recorded"} · SMS alerts {profile.smsConsent ?? "no consent recorded"}</p>
      <details><summary>Contact and notes</summary>
        <form className="stack" key={profile.id + "/" + profile.revision} onSubmit={(event) => void update(event, profile)}>
          <div className="cols">
            <Field label="Name"><input name="name" defaultValue={profile.name} maxLength={120} required /></Field>
            <Field label="Email"><input name="email" type="email" defaultValue={profile.email ?? ""} maxLength={254} /></Field>
            <Field label="Phone"><input name="phone" type="tel" defaultValue={profile.phone ?? ""} maxLength={40} /></Field>
            <Field label="Internal note"><textarea name="note" defaultValue={profile.note ?? ""} maxLength={500} /></Field>
          </div>
          <div><Button type="submit" disabled={busy}>Save customer</Button></div>
        </form>
      </details>
      {!!profile.orders.length && <ul>{profile.orders.map((entry) => <li key={entry.id}>
        {pickupLabel(entry.pickup_at)} · {entry.items.join(", ")} · {entry.cancelled_at ? "Canceled" : entry.picked_up_at ? "Completed" : entry.status === "held" ? "Payment pending" : entry.status}
        <Button tone="ghost" onClick={() => showOrder(entry.id)}>View order</Button>
      </li>)}</ul>}
    </> : <>
      <form className="actions" onSubmit={(event) => {
        event.preventDefault();
        setFilter({ query: String(new FormData(event.currentTarget).get("query") ?? "").trim(), page: 0 });
      }}>
        <Field label="Search customers"><input name="query" type="search" maxLength={120} defaultValue={filter.query} /></Field>
        <Button type="submit">Search</Button>
        {order && !linked && <Button tone="secondary" disabled={busy} onClick={() => void link()}>Create customer from this order</Button>}
      </form>
      {!customers.length && !error && <p>No customers match this search.</p>}
      {!!customers.length && <ul className="stack">{customers.map((entry) =>
        <li key={entry.id} className="line"><span>{entry.name}{entry.email ? " · " + entry.email : ""}{entry.phone ? " · " + entry.phone : ""}</span>
          <Button tone="secondary" disabled={busy} onClick={() => void perform(() => select(entry.id))}>View customer</Button></li>)}</ul>}
      {(filter.page > 0 || more) && <div className="actions">
        <Button tone="secondary" disabled={filter.page === 0} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Previous page</Button>
        <Button tone="secondary" disabled={!more || filter.page === 200} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Next page</Button>
      </div>}
    </>}
  </section>;
}
