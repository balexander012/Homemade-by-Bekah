"use client";

import { useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { imageAccept, uploadPhoto } from "@/lib/images";
import { BakeryAlerts } from "./bakery-alerts";
import { Photo } from "./photos";
import { categories, ideaStatuses, type Doc, type Entry } from "@/lib/domain";
import { defaultPolicies } from "@/lib/sample";
import { recordsOf } from "@/lib/store";
import type { WorkspaceStore } from "@/lib/use-workspace";
import { Card, PageHeader, SectionLabel, StatusDot, Switch } from "./notebook/primitives";
import { Button, Field, Heading, Status, message } from "./ui";

export type Theme = "system" | "light" | "dark";
const emptyIdea: Doc<"idea"> = { name: "", description: "", category: "Cookies", link: "", notes: "", priority: "Normal", status: "Idea" };

export function More({ store, theme, setTheme, signOut, demo, createRecipe, schedule, client, workspace, alerts, alertMessage, toggleAlerts, pickupAlerts, togglePickupAlerts, advanced, section = "settings" }: {
  store: WorkspaceStore; client: SupabaseClient | null; workspace: string; theme: Theme; setTheme: (theme: Theme) => void; signOut: () => void; demo: boolean;
  alerts: boolean; alertMessage: string; toggleAlerts: () => void;
  pickupAlerts: boolean; togglePickupAlerts: () => void;
  advanced?: { name: string; open: () => void }[];
  createRecipe: (name: string) => void; schedule: (name: string, date?: string) => void; section?: "settings" | "ideas";
}) {
  const [editor, setEditor] = useState<{ id?: string; document: Doc<"idea"> }>();
  const [image, setImage] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const policies = recordsOf(store.records, "policy");
  const ideas = recordsOf(store.records, "idea").sort((left, right) => left.document.name.localeCompare(right.document.name));
  const save = (original?: Entry<"idea">) => {
    setEditor(original ? { id: original.id, document: original.document } : { document: emptyIdea });
    setError("");
    setImage(undefined);
  };
  const patch = (partial: Partial<Doc<"idea">>) => { if (editor) setEditor({ ...editor, document: { ...editor.document, ...partial } }); };
  return <>{section === "ideas" ? <Heading title="Recipe ideas" /> : <PageHeader title="Settings" eyebrow="Preferences and account" />}<div className="stack">
    {section === "ideas" && <section className="panel stack"><div className="panel-head"><div><h2>Recipe ideas</h2><p className="muted" style={{ margin: 0 }}>Products to try, even before there is a recipe.</p></div><Button onClick={() => save()}>Add idea</Button></div>
      {editor && <form className="row stack" onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true); setError("");
        try {
          const id = editor.id ?? crypto.randomUUID();
          const path = image && client ? await uploadPhoto(client, `${workspace}/ideas/${id}`, image, crypto.randomUUID()) : editor.document.image;
          store.put("idea", { ...editor.document, image: path }, id);
          setEditor(undefined);
        } catch (cause) { setError(message(cause)); }
        finally { setBusy(false); }
      }}>
        <div className="cols">
          <Field label="Idea name"><input required value={editor.document.name} onChange={(e) => patch({ name: e.target.value })} /></Field>
          <Field label="Category"><input required list="idea-categories" value={editor.document.category} onChange={(e) => patch({ category: e.target.value })} /></Field>
          <datalist id="idea-categories">{categories.map((name) => <option key={name} value={name} />)}</datalist>
          <Field label="Inspiration link"><input type="url" value={editor.document.link} onChange={(e) => patch({ link: e.target.value })} /></Field>
          <Field label="Target baking date"><input type="date" value={editor.document.target ?? ""} onChange={(e) => patch({ target: e.target.value || undefined })} /></Field>
          <Field label="Priority"><select value={editor.document.priority} onChange={(e) => patch({ priority: e.target.value as typeof emptyIdea.priority })}>
            {["Low", "Normal", "High"].map((name) => <option key={name}>{name}</option>)}</select></Field>
          <Field label="Idea status"><select value={editor.document.status} onChange={(e) => patch({ status: e.target.value as typeof emptyIdea.status })}>
            {ideaStatuses.map((name) => <option key={name}>{name}</option>)}</select></Field>
        </div>
        <Field label="Description"><textarea value={editor.document.description} onChange={(e) => patch({ description: e.target.value })} /></Field>
        <Field label="Notes"><textarea value={editor.document.notes} onChange={(e) => patch({ notes: e.target.value })} /></Field>
        {client && <Field label="Inspiration image"><input type="file" accept={imageAccept} onChange={(e) => setImage(e.target.files?.[0])} /></Field>}
        {error && <p role="alert" className="notice error">{error}</p>}
        <div className="actions"><Button type="submit" disabled={busy || Boolean(image && !store.online)}>Save idea</Button><Button tone="ghost" onClick={() => setEditor(undefined)}>Cancel</Button></div>
      </form>}
      {!ideas.length && !editor && <p className="muted">No ideas saved yet.</p>}
      {ideas.map((idea) => <details className="row" key={idea.id}><summary>{idea.document.name} · {idea.document.status}</summary><div className="stack">
        {idea.document.description && <p>{idea.document.description}</p>}{idea.document.notes && <p>{idea.document.notes}</p>}
        {client && idea.document.image && <div className="max-w-sm"><Photo client={client} alt={idea.document.name} path={idea.document.image} /></div>}
        {idea.document.link && <a href={idea.document.link} target="_blank" rel="noreferrer">Open inspiration</a>}
        <div className="actions"><Button tone="secondary" onClick={() => createRecipe(idea.document.name)}>Create recipe draft</Button>
          <Button tone="secondary" onClick={() => schedule(idea.document.name, idea.document.target)}>Plan a bake</Button>
          <Button tone="ghost" onClick={() => save(idea)}>Edit idea</Button></div>
      </div></details>)}
    </section>}
    {section === "settings" && <div className="nb-settings stack">
      <section><SectionLabel>Appearance</SectionLabel><Card grouped>
        <label className="nb-setting-row"><span><strong>Theme</strong><small>Bakery Light by day, Kitchen Dark at night</small></span>
          <select aria-label="Kitchen theme" value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
            <option value="system">Match device</option><option value="light">Bakery Light</option><option value="dark">Kitchen Dark</option>
          </select></label>
      </Card></section>
      <section><SectionLabel>Notifications</SectionLabel><Card grouped>
        {client ? <BakeryAlerts client={client} compact /> : <div className="nb-setting-row"><span><strong>New orders</strong>
          <small>Sign in to enable push alerts</small></span><Switch label="New order alerts" checked={false} disabled onChange={() => {}} /></div>}
        <div className="nb-setting-row"><span><strong>Baking timers</strong><small>Alerts on this device when allowed</small></span>
          <Switch label={alerts ? "Turn off timer notifications" : "Enable timer notifications"} checked={alerts} onChange={toggleAlerts} /></div>
        {alertMessage && <p role="status" className="nb-setting-row">{alertMessage}</p>}
        <div className="nb-setting-row"><span><strong>Pickup reminders</strong><small>Same-day reminders while the kitchen is open</small></span>
          <Switch label="Pickup reminders" checked={pickupAlerts} disabled={!client} onChange={togglePickupAlerts} /></div>
      </Card></section>
      <section><SectionLabel>Bakery</SectionLabel><Card grouped>
        <div className="nb-setting-row"><span><strong>Pickup location</strong><small>Shared privately after ordering</small></span><StatusDot>Private</StatusDot></div>
        <div className="nb-setting-row"><strong>Business name</strong><span>Homemade by Bekah</span></div>
      </Card></section>
      <section><SectionLabel>Account</SectionLabel><Card grouped>
        <div className="nb-setting-row"><strong>{demo ? "Local demo" : "Signed in"}</strong>
          {!demo && !confirm && <button className="nb-text-action" type="button" onClick={() => setConfirm(true)}>Sign out</button>}</div>
        {!demo && confirm && <div className="nb-setting-row nb-sign-out"><p>{Object.keys(store.queue).length > 0 ?
          "This device has unsynced changes. Sync first to keep them." : "Signing out clears the kitchen data saved on this device."}</p>
          <div className="actions"><Button onClick={signOut}>Confirm sign out</Button><Button tone="secondary" onClick={() => void store.sync()}>Sync now</Button><Button tone="ghost" onClick={() => setConfirm(false)}>Stay signed in</Button></div>
        </div>}
        <details className="nb-advanced"><summary className="nb-setting-row"><span><strong>Advanced</strong><small>Connections and troubleshooting for Blake</small></span></summary>
          <div className="nb-setting-row"><div className="actions">{advanced?.map(({ name, open }) =>
            <Button key={name} tone="secondary" onClick={open}>{name}</Button>)}</div></div>
        </details>
      </Card></section>
    </div>}
  </div></>;
}
