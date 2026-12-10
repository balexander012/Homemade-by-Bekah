"use client";

import { useRef, useState } from "react";
import { Camera, ChefHat, CircleAlert, Clock3, LayoutDashboard, ReceiptText, Search } from "lucide-react";
import { Brand, Button, Field, Status } from "./ui";
import { timerTime } from "@/lib/domain";

const palette = [
  { label: "Olive", token: "brand-primary" },
  { label: "Page", token: "background" },
  { label: "Surface", token: "surface" },
  { label: "Text", token: "text-primary" },
  { label: "Border", token: "border" },
  { label: "Ready", token: "status-ready" },
  { label: "Review", token: "status-warn" },
  { label: "Alert", token: "status-danger" },
] as const;

function Appearance({ theme }: { theme: "light" | "dark" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [state, setState] = useState<"empty" | "loading" | "error">("empty");
  const [checked, setChecked] = useState(false);
  return <section className="styleguide-theme stack" data-kitchen-theme={theme} aria-label={theme === "light" ? "Bakery Light" : "Kitchen Dark"}>
    <header className="stack compact">
      <h2>{theme === "light" ? "Bakery Light" : "Kitchen Dark"}</h2>
      <div className="styleguide-brand"><Brand variant="primary" /><Brand /><Brand variant="monogram" /></div>
    </header>
    <section className="stack compact">
      <h3>Colors</h3>
      <ul className="styleguide-palette">{palette.map(({ label, token }) =>
        <li key={token}><span aria-hidden="true" style={{ background: `var(--${token})` }} />{label}</li>)}</ul>
    </section>
    <section className="stack compact">
      <h3>Typography and quantities</h3>
      <p className="styleguide-display">Today’s Plan</p>
      <p>Friday, Dec 11 · Mix the dough until smooth.</p>
      <div className="line"><strong className="styleguide-ingredient">330 g</strong>
        <time className="styleguide-clock" dateTime="PT24M18S">{timerTime(24 * 60_000 + 18_000)}</time></div>
    </section>
    <section className="stack compact">
      <h3>Controls</h3>
      <div className="actions">
        <Button onClick={() => dialog.current?.showModal()}>Review batch</Button>
        <Button tone="secondary" onClick={() => setChecked(!checked)}>{checked ? "Undo check" : "Check stock"}</Button>
        <Button tone="ghost" className="styleguide-destructive" onClick={() => setChecked(false)}>Clear sample</Button>
      </div>
      <Field label="Search"><input type="search" placeholder="Search recipes" /></Field>
      <div className="cols"><Field label="Bake date"><input type="date" defaultValue="2026-12-11" /></Field>
        <Field label="Cookies"><input type="number" min="1" defaultValue="12" /></Field></div>
      <label className="check"><input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        <span>Butter weighed</span></label>
    </section>
    <section className="stack compact">
      <h3>Navigation and order rows</h3>
      <div className="styleguide-nav line"><span><LayoutDashboard aria-hidden="true" />Today</span>
        <span><ReceiptText aria-hidden="true" />Orders</span><span><ChefHat aria-hidden="true" />Bake</span><span><Camera aria-hidden="true" />Photos</span></div>
      <div className="overview-list"><div className="overview-row">
        <span className="pickup-clock"><strong>10:15 AM</strong><small>Sat, Dec 12</small></span>
        <span className="overview-copy"><strong>Example pickup</strong><small>12 Chocolate Chip cookies</small><Status>Ready</Status></span>
      </div></div>
      <div className="line row"><strong>Flour</strong><span>240 g available</span><Status>Review stock</Status></div>
    </section>
    <section className="stack compact">
      <h3>Photo gallery and filmstrip</h3>
      <ol className="styleguide-filmstrip">{[1, 2, 3].map((number) =>
        <li key={number}><div className="styleguide-thumbnail" aria-hidden="true"><Camera /></div><small>{number}{number === 1 ? " · Primary" : ""}</small></li>)}</ol>
    </section>
    <section className="stack compact">
      <h3>Feedback</h3>
      <div className="actions">
        <Status>Approved</Status><Status>Timer running</Status><Status>Overdue</Status>
        <Button tone="ghost" onClick={() => {
          clearTimeout(timer.current);
          setState("loading");
          timer.current = setTimeout(() => setState("error"), 900);
        }}>Try feedback</Button>
      </div>
      {state === "empty" && <div className="line row"><Search aria-hidden="true" /><span>No matching orders.</span></div>}
      {state === "loading" && <p className="muted" role="status">Checking orders…</p>}
      {state === "error" && <p className="notice error" role="alert"><CircleAlert aria-hidden="true" /> Couldn’t check orders. Try again.</p>}
    </section>
    <dialog ref={dialog} className="kitchen-dialog styleguide-theme" aria-label="Review batch">
      <div className="stack">
        <div className="line"><Clock3 aria-hidden="true" /><h2>Review batch</h2></div>
        <p>Chocolate Chip cookies · 12 pieces</p>
        <form method="dialog" className="actions"><Button tone="secondary" type="submit">Close</Button></form>
      </div>
    </dialog>
  </section>;
}

export function Styleguide() {
  return <div className="stack"><h1>Styleguide</h1>
    <div className="styleguide-grid"><Appearance theme="light" /><Appearance theme="dark" /></div>
  </div>;
}
