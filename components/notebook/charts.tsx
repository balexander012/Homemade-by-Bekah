"use client";

import { useId, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

export type SalesDay = { date: string; sales: number; costs: number };
type Point = [number, number];
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const wholeDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const usd = (amount: number) => dollars.format(amount);
export const usdWhole = (amount: number) => wholeDollars.format(amount);
const shortDate = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(date));
const weekday = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "narrow" }).format(new Date(date));
function smoothPath(points: Point[], baseline: number) {
  return points.map(([x, y], i) => {
    if (!i) return `M${x} ${y}`;
    const a = points[i - 2] ?? points[i - 1];
    const b = points[i - 1];
    const d = points[i + 1] ?? [x, y];
    const clamp = (value: number) => Math.min(baseline, value);
    return `C${b[0] + (x - a[0]) / 6} ${clamp(b[1] + (y - a[1]) / 6)} ${x - (d[0] - b[0]) / 6} ${clamp(y - (d[1] - b[1]) / 6)} ${x} ${y}`;
  }).join(" ");
}
function series(values: readonly number[], width: number, height: number, baseline = 0, top = Math.max(1, ...values)) {
  return values.map((value, index): Point => [index * width / Math.max(1, values.length - 1),
    height - (value - baseline) / (top - baseline) * height * .9375]);
}

function Plot({ days, active, miniature = false }: { days: SalesDay[]; active: number; miniature?: boolean }) {
  const id = useId();
  const base = Math.min(0, ...days.map(({ sales, costs }) => Math.min(sales, costs)));
  const top = Math.max(50, Math.ceil(Math.max(...days.map(({ sales, costs }) => Math.max(sales, costs))) / 50) * 50);
  const sales = series(days.map((day) => day.sales), 600, 160, base, top);
  const costs = series(days.map((day) => day.costs), 600, 160, base, top);
  const line = smoothPath(sales, 160);
  const point = sales[active];
  return <>
    {!miniature && <div className="nb-chart-grid" aria-hidden="true">{[top, (top + base) / 2, base].map((value) =>
      <span key={value}><small>{usdWhole(value)}</small></span>)}</div>}
    <svg viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor="var(--chart-1)" stopOpacity=".34"/><stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0"/></linearGradient></defs>
      {sales.length > 1 && <path d={line + " L600 160 L0 160 Z"} fill={`url(#${id})`}/>}
      <path d={line} className="nb-sales-line" vectorEffect="non-scaling-stroke"/>
      <path d={smoothPath(costs, 160)} className="nb-cost-line" vectorEffect="non-scaling-stroke"/>
    </svg>
    {point && <span className="nb-chart-dot" style={{ left: point[0] / 6 + "%", top: point[1] / 1.6 + "%" }} />}
  </>;
}

export function AreaChart({ days }: { days: SalesDay[] }) {
  const [hovered, setHovered] = useState<number>();
  const best = days.reduce((index, day, i) => day.sales > days[index].sales ? i : index, 0);
  const index = hovered ?? best;
  const day = days[index];
  const stride = Math.max(1, Math.ceil((days.length - 1) / 4));
  return <section className="nb-money-card nb-chart-card">
    <header><h2>Sales and costs</h2><div className="nb-chart-legend" aria-hidden="true"><span>Sales</span><span>Costs</span></div></header>
    {day ? <>
      <div className="nb-chart-plot" onPointerMove={(event) => {
        if (event.pointerType === "touch" && !event.buttons) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        setHovered(Math.min(days.length - 1, Math.max(0, Math.round((event.clientX - bounds.left) / bounds.width * (days.length - 1)))));
      }} onPointerLeave={() => setHovered(undefined)} onPointerUp={() => setHovered(undefined)} onPointerCancel={() => setHovered(undefined)}>
        <Plot days={days} active={index} />
        {hovered != null && <span className="nb-chart-guide" style={{ left: index * 100 / Math.max(1, days.length - 1) + "%" }}/>}
        <span className="nb-chart-tooltip" aria-hidden="true" style={{ left: `clamp(63px, ${index * 100 / Math.max(1, days.length - 1)}%, calc(100% - 63px))` }}>
          {usdWhole(day.sales)} · {shortDate(day.date)}{hovered != null && <small>{usdWhole(day.costs)} costs</small>}
        </span>
      </div>
      <div className="nb-chart-labels">{days.filter((_, i) => i % stride === 0 || i === days.length - 1).map(({ date }) => <span key={date}>{shortDate(date)}</span>)}</div>
      <details className="nb-chart-values"><summary>Daily figures</summary><ul>{days.map((entry) =>
        <li key={entry.date}>{shortDate(entry.date)} · {usd(entry.sales)} sales · {usd(entry.costs)} costs</li>)}</ul></details>
    </> : <p className="muted">No daily totals for this period.</p>}
  </section>;
}

export function Sparkline({ values }: { values: number[] }) {
  const path = smoothPath(series(values, 200, 50, Math.min(0, ...values)), 50);
  return <svg className="nb-sparkline" viewBox="0 0 200 50" preserveAspectRatio="none" aria-hidden="true">
    {values.length > 1 && <path d={path + " L200 50 L0 50 Z"} fill="var(--honey-200)" opacity=".18"/>}
    <path d={path} fill="none" stroke="var(--honey-200)" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
  </svg>;
}

export function ProfitHero({ profit, kept, trend, estimate, values }: { profit: number | null; kept: number | null; trend?: string; estimate?: boolean; values: number[] }) {
  return <section className="nb-profit"><div><p>Profit{profit !== null && estimate ? " (est.)" : ""}</p><strong>{profit === null ? "—" : usdWhole(profit)}</strong>
    {kept !== null && <span>{Math.round(kept * 100)}% kept</span>}{trend && <small>{trend}</small>}</div>
    {profit !== null && <Sparkline values={values} />}</section>;
}

export function StatTile({ label, value, detail, color }: { label: string; value: string; detail?: string; color: "sale" | "cost" | "fee" }) {
  return <section className="nb-stat-tile" data-color={color}><p>{label}</p><strong>{value}</strong>{detail && <small>{detail}</small>}</section>;
}

export function Donut({ slices, kept }: { slices: { name: string; amount: number }[]; kept: number | null }) {
  const total = slices.reduce((sum, slice) => sum + Math.max(0, slice.amount), 0);
  let cumulative = 0;
  return <section className="nb-money-card"><h2>Where each dollar went</h2>
    <div className="nb-donut"><div className="nb-donut-plot">
      <svg viewBox="0 0 42 42" aria-hidden="true"><circle cx="21" cy="21" r="15.915" className="nb-donut-base"/>
        {slices.map(({ amount, name }, index) => {
          const percent = total ? Math.max(0, amount) / total * 100 : 0;
          const offset = cumulative;
          cumulative += percent;
          return percent > 0 && <circle key={name} cx="21" cy="21" r="15.915" transform="rotate(-90 21 21)"
            stroke={`var(--chart-${index + 1})`} strokeDasharray={`${Math.max(0, percent - .8)} ${100 - Math.max(0, percent - .8)}`}
            strokeDashoffset={-offset} />;
        })}
      </svg>
      <div><strong>{kept === null ? "—" : Math.round(kept * 100) + "¢"}</strong><small>kept per $1</small></div>
    </div><ul>{slices.map(({ name, amount }, index) => <li key={name} style={{ "--swatch": `var(--chart-${index + 1})` } as React.CSSProperties}>
      <span><i aria-hidden="true"/>{name}</span><span>{total && amount >= 0 ? Math.round(amount / total * 100) + "%" : "—"}</span><strong>{usd(amount)}</strong>
    </li>)}</ul></div>
  </section>;
}

export function BarList({ items }: { items: { name: string; revenue: number; quantity: number; margin: number | null; color: number }[] }) {
  const top = Math.max(1, ...items.map((row) => row.revenue));
  return <section className="nb-money-card"><h2>Best sellers</h2>
    {items.length ? <ul className="nb-bar-list">{items.map((item) => <li key={item.name}>
      <div><span>{item.name}</span><strong>{usd(item.revenue)}</strong></div>
      <span className="nb-bar-track" aria-hidden="true"><i style={{ width: Math.max(0, item.revenue / top * 100) + "%", background: `var(--chart-${item.color})` }}/></span>
      <small>{item.quantity} sold{item.margin !== null && ` · ${Math.round(item.margin * 100)}% margin`}</small>
    </li>)}</ul> : <p className="muted">No matched product sales in this period.</p>}
  </section>;
}

export function WeekSalesCard({ days, sales, profit, change, estimate, open }: {
  days: SalesDay[]; sales: number; profit: number | null; change: number | null; estimate: boolean; open: () => void;
}) {
  if (!days.length) return null;
  return <button className="nb-week-sales nb-money-card hb-tap hb-card" type="button" aria-label="Sales this week, open Money" onClick={open}>
    <span className="nb-week-figures"><span>Sales this week</span><strong>{usdWhole(sales)}</strong>
      {change !== null && <small data-down={change < 0}>{change > 0 ? <ChevronUp size={14}/> : change < 0 ? <ChevronDown size={14}/> : null}
        {change === 0 ? "Same as last week" : `${Math.round(Math.abs(change) * 100)}% vs last week`}</small>}
      <small>{profit === null ? "Profit pending costs" : `Profit ${usdWhole(profit)}${estimate ? " est." : ""}`}</small></span>
    <span className="nb-week-graph" aria-hidden="true"><span className="nb-chart-plot"><Plot days={days} active={days.length - 1} miniature /></span>
      <span className="nb-chart-labels">{days.map(({ date }, index) => <span key={date}>{index === days.length - 1 ? "Today" : weekday(date)}</span>)}</span>
    </span>
  </button>;
}
