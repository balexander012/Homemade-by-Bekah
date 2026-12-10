# 03. Components

Build these once, use everywhere. Sizes are given as Regular / Compact (iPhone). Every component reads the `compact` flag from a context provider set by the shell, so pages never branch on device.

Suggested files: `components/ui/*.tsx` for primitives, `components/charts/*.tsx` for charts. Keep each under about 150 lines.

---

## SectionLabel

Small uppercase label followed by a hairline that fills the rest of the row.

- Flex row, `align-items: center`, gap 10px.
- Text 12px 600 uppercase, letter-spacing .16em. Color `--olive-700` by default; `--walnut-600` for pickup and customer related sections (Pickups, Pickup windows, Customer emails).
- Rule: `flex: 1; height: 1px; background: var(--line-200)`.
- Margin top 20px when it starts a new block.

## StatStrip (Today)

Four numbers in a row between two hairlines.

- Grid `repeat(auto-fit, minmax(120px / 70px, 1fr))`, 1px `--line-200` top and bottom border.
- Each cell: padding `12px 0 12px 16px` / `10px 0 10px 12px`, 1px left rule except the first.
- Number Fraunces 26px / 22px tabular, label below 11.5px / 10.5px 600 uppercase .12em `--ink-600`, 5px gap.
- On iPhone all four stay on one row.

## ListRow

The basic row for bake items, shopping items, inventory, recipes lists, settings.

- Min height 46px / 44px, 1px `--divider-soft` bottom border, flex row, gap 12px, `align-items: center`.
- Left: optional leading element (checkbox, dot, time).
- Middle `flex: 1; min-width: 0`: title 15px / 14.5px 600, secondary 13px / 12.5px `--ink-600`. Secondary lines that can be long get one-line ellipsis.
- Right: quantity 20px / 18px 700 tabular, optional unit 13px / 12.5px `--ink-600` in a fixed 50px column so numbers line up.
- Whole row is the tap target when it navigates (`<a>`), with press scale and pointer hover tint.

## StatusDot

`<span>` 8px circle in the status color, then the word in 13px / 12.5px 700 in the same color, 6px gap. Words: Ready, Preparing, Not started, Paid, Unpaid, Good, Low, Count, Live, Draft changes, Private only, Sent, Scheduled, Testing.

## Pill button

See header actions in `02-layout-and-navigation.md`. Row-level small pill (Mark picked up):

- Height 36px / 32px, padding 0 14px / 0 12px, radius 999px, 13.5px / 12.5px 700, `white-space: nowrap; flex: none`.
- Default: `--paper-0` background, `--olive-700` text, 1.5px `--olive-600` border. Label "Mark picked up" / "Mark done".
- Done: `--olive-100` background and border, `--status-ready` text, label "Picked up". Tapping again undoes (with a 5 second Undo toast in code).

## SegmentedControl

Used for Orders (Pickups / New / All), Money (7 days / 30 days / This month), Mac Orders filters.

- Track: inline-flex, padding 4px, gap 4px, radius 12px, `--linen-100`.
- Segment: height 36px / 32px, padding 0 14px / 0 11px, radius 9px, 14px / 13px 600, `white-space: nowrap`.
- Selected: `--paper-0` background, `--olive-700` text, shadow 1. Unselected: transparent, `--ink-600`.
- `role="group"` with `aria-label`, each segment `aria-pressed`.

## Chip

Filter chips (Recipes, Inventory).

- Height 38px / 34px, padding 0 15px / 0 13px, radius 999px, 14px / 13px 600, `white-space: nowrap`.
- Selected: `--olive-600` background and border, cream text. Unselected: `--paper-0` background, 1px `--line-200` border, `--ink-900` text.
- Wrap with 8px gap.

## Switch

- Track 52x32, radius 999px, padding 3px, flex. On: `--olive-600`, knob right. Off: `--switch-off`, knob left.
- Knob 26px circle `--paper-0`, shadow `0 1px 3px rgba(0,0,0,.2)`.
- Real `<button role="switch" aria-checked>` with an `aria-label`.

## Round checkbox (Shopping)

- 28px circle, 2px `--ink-400` border. Checked: `--olive-600` fill and border with a 16px cream check (stroke 3).
- Checked row: content at 50% opacity, title struck through. The whole row toggles.

## Card

- `--paper-0` background, 1px `--line-200` border, radius 14px to 18px, padding 16px 18px.
- Interactive cards get the hover lift and press scale.
- Grouped card (Settings, More, Today shopping/to-do): rows inside separated by 1px `--divider-soft`, `overflow: hidden`.

## StatusBanner

Full-width soft olive bar for something happening now (Morning bake on Today, ordering status on Website).

- Min height 46px / 44px, padding 8px 16px, radius 14px, `--olive-100` background.
- Left 10px dot (warn color while proofing), title 16px 700, subtitle 14px `--ink-600`, right side big timer 20px / 18px 700 `--status-warn`.

## WeekStrip (Planner)

- 7 equal columns, gap 6px. Each day is a button 72px tall, radius 12px, column flex centered with 5px gap: weekday 11px 600 uppercase, date Fraunces 22px, up to 3 colored 6px dots for events (green `#3F6B4A` bake, walnut pickup, warn `#8A5F14` prep, slate website or info).
- Selected day: `--olive-600` background, cream text, dots turn cream. Others `--paper-0` with border.
- Agenda below: rows with time (60px column, 15px 600 `--ink-600`), 4px colored bar, title and type.

## Photo tile (Photos)

- Grid `repeat(auto-fill, minmax(96px, 1fr))`, gap 8px, aspect ratio 4:5, radius 10px.
- Numbered badge top left (22px pill, `rgba(255,253,248,.92)`), label bottom left in 12px 600 cream over the image (add a bottom gradient so it reads on light photos).
- "Add photo" tile: `--linen-100`, 1.5px dashed `#B8AE9C` border, "+" badge.

---

## Charts

No chart library is required. Everything is SVG plus HTML positioned on top, so text stays crisp and accessible. If Codex prefers a library, it must reproduce these looks exactly; plain SVG is recommended (no new dependency).

### Smooth line math (shared)

Points are evenly spaced on x. y is scaled to a "nice" top value: `top = ceil(max / 50) * 50`. ViewBox `0 0 600 160` for the big chart, `0 0 200 50` for sparklines. y for value v = `160 - v / top * 150` (leaves 10 units of headroom).

Curve: Catmull-Rom converted to cubic Beziers (tension 1/6), with control point y clamped so the curve never dips below the baseline:

```ts
function smoothPath(p: [number, number][], baseline: number) {
  return p.map((c, i) => {
    if (i === 0) return `M${c[0]} ${c[1]}`;
    const a = p[i - 2] ?? p[i - 1], b = p[i - 1], d = p[i + 1] ?? c;
    const cl = (y: number) => Math.min(baseline, y);
    const c1x = b[0] + (c[0] - a[0]) / 6, c1y = cl(b[1] + (c[1] - a[1]) / 6);
    const c2x = c[0] - (d[0] - b[0]) / 6, c2y = cl(c[1] - (d[1] - b[1]) / 6);
    return `C${c1x} ${c1y} ${c2x} ${c2y} ${c[0]} ${c[1]}`;
  }).join(" ");
}
// area = line + ` L600 160 L0 160 Z`
```

The SVG uses `preserveAspectRatio="none"` so it stretches to the container, and every stroke uses `vector-effect="non-scaling-stroke"` so lines stay the same thickness. Dots and labels are HTML elements positioned with percentages (x = i/(n-1)*100%, y = y/160*100%) so they are never stretched.

### AreaChart ("Sales and costs", Money)

- Card with title (Fraunces 18px / 17px) and a legend on the right: 14x3 olive bar "Sales", 14px dashed honey line "Costs", 12px 600 `--ink-600`.
- Plot area height 170px / 130px, left margin 34px for y labels.
- Three dashed gridlines (1px dashed `--divider-soft`) at top, middle and 0 with labels `$250`, `$125`, `$0` (11px `--ink-400`, right aligned in the margin).
- Sales: area fill with a vertical gradient from olive at 34% opacity to 0, then the olive line 2.5px, round joins.
- Costs: honey dashed line 2px, dash `5 5`. Costs per day = that day's ingredients plus packaging plus card fees.
- Best day marker: 12px circle, `--paper-0` fill, 3px olive border, 5px soft olive ring. Label above it: dark pill (`--ink-900`, cream 12px 700, radius 8px) "$210 · Dec 5".
- X labels under the plot, spaced evenly, 11px 600 `--ink-400` (4 or 5 labels, not every day).
- Interaction (code, not shown in the static design): on hover or touch-drag, a vertical 1px `--line-200` guide follows the nearest day and the pill shows that day's sales and costs. Release returns to the best day.

### Sparkline (Profit hero card)

- 60% of the card width, 64px tall, pinned bottom right. Honey-200 line 2px plus honey-200 area at 18% opacity. Purely decorative (`aria-hidden`).

### Donut ("Where each dollar went")

- SVG `viewBox="0 0 42 42"`, circle radius 15.915 (circumference 100, so dash lengths are percentages), stroke width 7, rotated -90deg so it starts at 12 o'clock.
- Background ring `--linen-100`. One circle per slice with `stroke-dasharray="{pct - 0.8} {100 - pct + 0.8}"` and `stroke-dashoffset="{-cumulative}"`. The 0.8 creates a small gap between slices.
- Order: Profit (olive), Ingredients (honey), Packaging (walnut), Card fees (slate).
- Center text: Fraunces 24px olive-700 "71¢", below it 10.5px 600 "kept per $1".
- Size 140px / 116px. Legend to the right: 10px rounded square swatch, name 14px 600, percent 13px `--ink-600`, amount 14px 700 in a 64px right-aligned column.
- On first render animate each slice's dasharray from 0 over 0.6s (skip with reduced motion).

### BarList ("Best sellers")

- One block per product: name 14px 600 left, revenue 14px 700 right; then a 10px tall track (`--linen-100`, radius 999px) with a fill in the product color, width = revenue / top product revenue; then "84 sold · 72% margin" 12px `--ink-600`.
- 12px between products. Fill width animates over 0.5s.

### StatTile and ProfitHero (Money)

- ProfitHero: spans 2 columns on iPad and the full row on iPhone. Min height 132px, radius 18px, padding 16px 18px, background `linear-gradient(135deg, #4A5530 0%, #5E6B3C 60%, #6E7A4C 100%)`, cream text. Label "PROFIT (EST.)" 11px 700 .16em honey-200. Number Fraunces 46px / 36px. Next to it a "71% kept" badge (3px 9px, radius 999px, `rgba(250,246,236,.16)`, 12px 700 honey-300). Under it the trend line 13px at 78% cream ("+11% vs the same days in November"). Sparkline behind.
- StatTile: `--paper-0`, 1px border, radius 16px, padding 14px 16px / 12px 10px 12px 14px, 4px colored stripe on the left edge. Label 11px 700 uppercase .14em, number Fraunces 26px / 19px in the stripe's text color, sub line 12px `--ink-600`.
  - Sales: stripe olive, number olive-700, "23 orders · avg $31.48".
  - Cost of goods: stripe honey, number `#8A5F14`, "26% of sales".
  - Card fees: stripe slate, number slate, "3% of sales".
- Grid: `repeat(auto-fit, minmax(150px / 96px, 1fr))`, gap 12px / 8px. On iPad that is hero (2 cols) plus 3 tiles in one row; on iPhone hero full width then 3 tiles in one row.

### WeekSalesCard (Today)

See `04-screens.md`, Today. Reuses the AreaChart math at a smaller size with no gridlines or axis, a dot on today, and single-letter day labels with "Today" last in olive-700.
