"use client";

import { Check } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export function SectionLabel({ children, pickup = false }: { children: ReactNode; pickup?: boolean }) {
  return <h2 className="nb-section-label" data-pickup={pickup}>{children}</h2>;
}

export function StatStrip({ items }: { items: { label: string; value: ReactNode }[] }) {
  return <dl className="nb-stat-strip">{items.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

type Row = { leading?: ReactNode; title: ReactNode; subtitle?: ReactNode; end?: ReactNode; quantity?: ReactNode; unit?: string };
export function ListRow({ leading, title, subtitle, end, quantity, unit, href, onClick }: Row & { href?: string; onClick?: () => void }) {
  const content = <>
    {leading}<span className="nb-row-copy"><strong>{title}</strong>{subtitle != null && <small>{subtitle}</small>}</span>
    {quantity != null && <strong className="nb-row-quantity">{quantity}</strong>}
    {unit && <small className="nb-row-unit">{unit}</small>}{end}
  </>;
  if (href) return <a className="nb-row hb-tap" href={href}>{content}</a>;
  if (onClick) return <button className="nb-row hb-tap" type="button" onClick={onClick}>{content}</button>;
  return <div className="nb-row">{content}</div>;
}

export type Tone = "ready" | "warn" | "danger" | "info" | "muted";
export function StatusDot({ children, tone = "muted" }: { children: ReactNode; tone?: Tone }) {
  return <span className="nb-status" data-tone={tone}>{children}</span>;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;
export function Pill({ children, tone = "primary", small = false, className = "", type = "button", ...props }:
  ButtonProps & { tone?: "primary" | "secondary"; small?: boolean }) {
  return <button {...props} type={type} className={"nb-pill hb-tap " + className} data-tone={tone} data-small={small}>{children}</button>;
}

export function SegmentedControl<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  return <div className="nb-segments" role="group" aria-label={label}>
    {options.map((option) => <button className="hb-tap" type="button" key={option.value}
      aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

export function Chip({ children, selected, ...props }: ButtonProps & { selected: boolean }) {
  return <button {...props} type="button" className="nb-chip hb-tap" aria-pressed={selected}>{children}</button>;
}

export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return <button className="nb-switch hb-tap" type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    onClick={() => onChange(!checked)}><span aria-hidden="true" /></button>;
}

export function Checkbox({ label, checked, onChange, children, disabled }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; children?: ReactNode; disabled?: boolean;
}) {
  return <button className="nb-checkbox hb-tap" type="button" role="checkbox" aria-label={label} aria-checked={checked}
    onClick={() => onChange(!checked)} disabled={disabled}><i aria-hidden="true">{checked && <Check size={16} strokeWidth={3} />}</i>{children}</button>;
}

export function Card({ children, className = "", grouped = false }: { children: ReactNode; className?: string; grouped?: boolean }) {
  return <div className={"nb-card " + className} data-grouped={grouped}>{children}</div>;
}

export function StatusBanner({ title, subtitle, timer, onClick }: { title: string; subtitle?: string; timer?: string; onClick?: () => void }) {
  const content = <><span aria-hidden="true" className="nb-banner-dot" /><span className="nb-row-copy"><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span>
    {timer && <strong className="nb-banner-time">{timer}</strong>}</>;
  return onClick ? <button className="nb-banner hb-tap" type="button" onClick={onClick}>{content}</button>
    : <div className="nb-banner">{content}</div>;
}

export function PageHeader({ title, eyebrow, action }: { title: ReactNode; eyebrow?: string; action?: ReactNode }) {
  return <header className="nb-page-header"><div>{eyebrow && <p>{eyebrow}</p>}<h1>{title}</h1></div>{action}</header>;
}

export function PageSkeleton({ label = "Loading" }: { label?: string }) {
  return <div className="nb-skeleton" role="status" aria-label={label}><i /><i /><i /></div>;
}
