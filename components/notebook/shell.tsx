"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Banknote, BookOpen, CalendarDays, Camera, ChefHat, ChevronLeft, ChevronRight, Ellipsis, Globe, House, Package, Settings, ShoppingBag, ShoppingCart, Timer } from "lucide-react";
import { Brand } from "../ui";
import { CompactProvider, usePhoneWidth } from "./compact";
import { Card, ListRow } from "./primitives";

export const primaryPages = [
  { tab: "Today", label: "Today", icon: House }, { tab: "Orders", label: "Orders", icon: ShoppingBag },
  { tab: "Bake", label: "Bake", icon: ChefHat }, { tab: "Recipes", label: "Recipes", icon: BookOpen },
  { tab: "Photos", label: "Photos", icon: Camera },
] as const;
export const businessPages = [
  { tab: "Calendar", label: "Planner", icon: CalendarDays }, { tab: "Shopping", label: "Shopping", icon: ShoppingCart },
  { tab: "Inventory", label: "Inventory", icon: Package }, { tab: "Website", label: "Website", icon: Globe },
  { tab: "Finance", label: "Money", icon: Banknote }, { tab: "More", label: "Settings", icon: Settings },
] as const;
const phonePages = [...primaryPages.slice(0,4), { tab: "Menu", label: "More", icon: Ellipsis }] as const;
const morePages = [primaryPages[4], ...businessPages];
export type NotebookPage = typeof primaryPages[number]["tab"] | typeof businessPages[number]["tab"] | "Menu";
export type NavBadge = Partial<Record<NotebookPage, number>>;
export type NavSummary = Partial<Record<NotebookPage, string>>;
type Baking = { label?: string; clock?: string; done?: boolean; open: () => void };

export function NotebookMenu({ open, summaries }: { open: (page: NotebookPage) => void; summaries: NavSummary }) {
  return <section className="stack">
    <header className="nb-page-header"><div><p>Business tools</p><h1>More</h1></div></header>
    <Card grouped>{morePages.map(({ tab, label, icon: Icon }) => <ListRow key={tab} title={label}
      subtitle={summaries[tab]} leading={<span className="nb-more-icon"><Icon size={18} aria-hidden="true" /></span>}
      end={<ChevronRight size={16} aria-hidden="true" />} onClick={() => open(tab)} />)}</Card>
  </section>;
}

export function NotebookShell({ page, pageKey, open, badges, baking, session, children }: {
  page: string; pageKey: string; open: (page: NotebookPage) => void; badges: NavBadge;
  baking?: Baking; session?: boolean; children: ReactNode;
}) {
  const compact = usePhoneWidth();
  const content = useRef<HTMLElement>(null);
  useEffect(() => { if (content.current) content.current.scrollTop = 0; }, [pageKey]);
  const more = morePages.some(({ tab }) => tab === page);
  const active = (tab: NotebookPage) => page === tab || (tab === "Recipes" && page === "Ideas")
    || (tab === "Menu" && more);
  const navButton = ({ tab, label, icon: Icon }: (typeof primaryPages)[number] | (typeof businessPages)[number] | (typeof phonePages)[number], mobile = false) =>
    <button className="nb-nav-item hb-tap" type="button" key={tab} aria-label={label} aria-describedby={!mobile && badges[tab] ? `nb-badge-${tab}` : undefined} aria-current={active(tab) ? "page" : undefined} onClick={() => open(tab)}>
      <Icon size={mobile ? 22 : 20} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span>
      {!mobile && Boolean(badges[tab]) && <small id={`nb-badge-${tab}`}>{badges[tab]}</small>}
    </button>;
  const resume = baking && <button className="nb-resume hb-tap persistent-bake" data-done={baking.done} type="button" onClick={baking.open}>
    <span className="nb-resume-icon"><Timer size={18} aria-hidden="true" /></span>
    <span><strong>Resume baking</strong>{baking.label && <small>{baking.label}</small>}</span>
    {baking.clock && <span className="nb-resume-clock"><span>{baking.label} · </span>{baking.clock}</span>}
  </button>;
  return <CompactProvider compact={compact}><div className="nb-shell" data-compact={compact} data-session={Boolean(session)} data-kitchen-theme={session ? "dark" : undefined} data-resume={Boolean(baking)}>
    <a href="#workspace" className="skip">Skip to content</a>
    {!session && <aside className="nb-sidebar">
      <div className="nb-brand"><Brand /></div>
      <nav className="nb-sidebar-list hb-scroll" aria-label="Main navigation">
        <p className="nb-business-label nb-main-label">Main</p>
        {primaryPages.map((entry) => navButton(entry))}
        <p className="nb-business-label">Business</p>
        {businessPages.map((entry) => navButton(entry))}
      </nav>
      {resume}
    </aside>}
    <main ref={content} id="workspace" className="nb-workspace hb-scroll">
      <div className="nb-page-content hb-page" key={pageKey}>
        {more && !session && <button type="button" className="nb-more-back hb-tap" onClick={() => {
          if (window.history.state?.bekahFromMore) window.history.back();
          else open("Menu");
        }}><ChevronLeft size={18} aria-hidden="true" /> More</button>}
        {children}
      </div>
    </main>
    {!session && <div className="nb-phone-chrome">{resume}
      <nav className="nb-tabbar" aria-label="Main navigation">{phonePages.map((entry) => navButton(entry, true))}</nav>
    </div>}
  </div></CompactProvider>;
}
