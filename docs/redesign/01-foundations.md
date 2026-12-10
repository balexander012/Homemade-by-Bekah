# 01. Foundations

All values below come from the design source. Use CSS custom properties from `brand/tokens.css` plus the additions in `tokens/redesign-tokens.css`. Never hard-code a hex value in a component.

## 1. Color

### Brand palette (already in `brand/tokens.css`)

| Token | Hex | Use |
|---|---|---|
| `--cream-50` | `#FAF6EC` | App background (light) |
| `--linen-100` | `#F1EADB` | Sidebar background, segmented control track, hover tint |
| `--paper-0` | `#FFFDF8` | Cards, inputs, active nav item, switch knob |
| `--line-200` | `#DED3BE` | Hairline borders, section rules, stat dividers |
| `--ink-900` | `#2B2721` | Main text |
| `--ink-600` | `#5F584D` | Secondary text, labels, inactive segmented text |
| `--olive-700` | `#4A5530` | Olive text on light, section labels, active nav text |
| `--olive-600` | `#5E6B3C` | Primary buttons, active chips, switches on, chart sales line |
| `--olive-300` | `#A7AF84` | Chevrons, muted olive |
| `--olive-100` | `#E3E5D2` | Status banners (Morning bake, Ordering open pill), "good" pill background |
| `--walnut-600` | `#6B4A33` | Pickups section label, packaging, chocolate chip product color |
| `--honey-500` | `#B88A3E` | Costs line, ingredients, cinnamon roll product color, cost-of-goods tile stripe |

### Status colors (dot plus word, never color alone)

| Token | Hex | Meaning |
|---|---|---|
| `--status-ready` | `#3F6B4A` | Ready, Good, Paid, Live, Sent |
| `--status-warn` | `#8A5F14` | Preparing, Count needed, Draft, price went up |
| `--status-danger` | `#9A3B26` | Low stock, problems |
| `--status-info` | `#45606B` | Scheduled, informational, card fees |
| (muted) | `#5F584D` | Not started, Private |

### New tokens added by the redesign (`tokens/redesign-tokens.css`)

| Token | Hex | Use |
|---|---|---|
| `--divider-soft` | `#ECE4D3` | Row separators inside lists (lighter than `--line-200`) |
| `--ink-400` | `#8F877A` | Chart axis labels, input borders (`1.5px`) |
| `--ink-500` | `#7A7266` | Inactive tab bar items |
| `--switch-off` | `#D6CDBB` | Switch track when off |
| `--honey-100` | `#F6EEDC` | Warm callout background, "margin under 75%" pill, price up badge |
| `--slate-100` | `#EEF1F2` | Info pill background ("Updated from your purchases") |
| `--berry-500` | `#A65F6E` | Chart-only accent (birthday cake cookies). Never for UI chrome |
| `--honey-200` | `#E8D3A0` | Text and sparkline on the dark olive profit card |
| `--honey-300` | `#F3E2B8` | "kept" badge text on the profit card |

### Chart palette (Money page and the Today sales card)

Fixed order, so a product or category always has the same color everywhere:

1. Profit / Sales: olive `#5E6B3C`
2. Ingredients / Cinnamon rolls: honey `#B88A3E`
3. Packaging / Chocolate chip cookies: walnut `#6B4A33`
4. Card fees: slate `#45606B`
5. Classic sourdough: olive `#5E6B3C`
6. Birthday cake cookies: berry `#A65F6E`

When a new product appears, assign from a fixed list in this order: walnut, honey, olive, berry, slate, `#7A8B5A`, `#9C7A55`. Store the color on the product so it never changes.

### Kitchen Dark (baking session and night theme)

| Role | Hex |
|---|---|
| Background | `#1C1B17` |
| Surface | `#26241F` (raised `#2E2B25`) |
| Border | `#3D3930` |
| Text | `#F3EEE3` |
| Secondary text | `#C7BFB0` |
| Olive accent | `#B7C08F` (links `#C9D1A4`) |
| Warn / timers | `#D9AE5C` |

Settings > Appearance offers "Match device" (default), Light, Dark. The baking session always uses Kitchen Dark.

## 2. Typography

Fonts are already self-hosted in `public/brand/fonts`:

- Display: Fraunces (variable, opsz 9 to 144, weights 300 to 600, italic available). Used for page titles, big numbers, day headers, card titles, times.
- Text: Source Sans 3 (400, 600, 700). Everything else.

Always set `font-variant-numeric: tabular-nums` on numbers that change or line up (money, quantities, times, timers).

### Type scale

"Regular" is iPad and Mac. "Compact" is iPhone (any width under 700px). The redesign uses one set of components with a `compact` flag; the values below are exactly what the design uses.

| Role | Font | Regular | Compact | Weight | Notes |
|---|---|---|---|---|---|
| Page title (h1) | Fraunces | 38px | 27px | 400 | line-height 1.1. Today adds italic olive "Bekah" |
| Eyebrow above title | Source Sans | 12px | 12px | 600 | uppercase, letter-spacing .14em, `--ink-600` |
| Section label with rule | Source Sans | 12px | 12px | 600 | uppercase, .16em, olive-700 (walnut for pickup related), followed by a 1px `--line-200` rule that fills the row |
| Group heading (day, card title) | Fraunces | 18px | 17px | 400 | "Bake today", "Wed, Dec 9", "Sales and costs" |
| Row title | Source Sans | 15px | 14.5px | 600 | |
| Row secondary | Source Sans | 13px | 12.5px | 400 | `--ink-600`, single line with ellipsis where noted |
| Quantity number | Source Sans | 20px | 18px | 700 | tabular |
| Time (pickups, orders) | Fraunces | 16px | 15px | 400 | AM/PM follows on the same line at 11px Source Sans 700, `--ink-600`, letter-spacing .04em, 3px gap |
| Stat number (Today strip) | Fraunces | 26px | 22px | 400 | |
| Stat label | Source Sans | 11.5px | 10.5px | 600 | uppercase .12em |
| Status word | Source Sans | 13px | 12.5px | 700 | color = status color, preceded by 8px dot |
| Button / pill text | Source Sans | 15px | 15px | 600 | |
| Small button (row action) | Source Sans | 13.5px | 12.5px | 700 | |
| Segmented control | Source Sans | 14px | 13px | 600 | |
| Chip | Source Sans | 14px | 13px | 600 | |
| Money hero number | Fraunces | 46px | 36px | 400 | |
| Money tile number | Fraunces | 26px | 19px | 400 | |
| Today sales number | Fraunces | 32px | 26px | 400 | |
| Chart axis / x labels | Source Sans | 11px | 10.5px | 600 | `--ink-400` |
| Baking step text (dark) | Fraunces | 25px | 25px | 400 | line-height 1.32 |

Minimum text size anywhere is 10.5px and only for chart labels and stat labels. Body text never goes below 12.5px.

## 3. Spacing

Base unit 4px. Common values: 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 34.

| Context | Regular | Compact |
|---|---|---|
| Page padding | 28px top, 34px sides, 34px bottom | 14px top, 16px sides, 24px bottom |
| Gap between page sections | 20px | 18px |
| Two-column section gap | 22px rows, 34px columns | stacks to one column |
| List row min height | 46px | 44px |
| Gap between cards in a grid | 12px | 8px to 12px |

Two-column layouts use `grid-template-columns: repeat(auto-fit, minmax(300px, 1fr))` so they collapse to one column on narrow widths with no breakpoint code.

## 4. Radius, borders, shadow

| Item | Value |
|---|---|
| Cards (Money, shopping list box, settings groups) | 14px to 18px (Money cards 18px, tiles 16px) |
| Banners (Morning bake, Website status) | 14px to 16px |
| Buttons and pills | 999px (fully round) |
| Segmented control track | 12px, inner buttons 9px |
| Inputs | 12px, border 1.5px `--ink-400` |
| Nav items | 10px |
| Icon tiles (More menu) | 10px, 34x34 |
| Borders | 1px `--line-200` for cards and rules, 1px `--divider-soft` between rows |
| Shadow 1 | `0 1px 2px rgba(43,39,33,.08)` active nav item, selected segment |
| Shadow on primary floating buttons | `0 6px 16px rgba(74,85,48,.25)` |
| Card hover lift | `0 8px 24px rgba(43,39,33,.10)` plus `translateY(-2px)` |

## 5. Motion

Calm, quick, never bouncy. All of it respects `prefers-reduced-motion: reduce` (turn off transforms and animations, keep instant state changes).

| What | Spec |
|---|---|
| Page enter | fade in plus slide up 6px, 0.3s, `cubic-bezier(.2,.7,.2,1)`. Key the animation on the page id so it replays on navigation |
| Press | `transform: scale(.97)` on `:active`, 0.12s |
| Hover (pointer devices only) | rows and nav items tint to `--linen-100`, 0.18s |
| Card hover | lift as above, 0.2s |
| Baking step change | slide in from 14px right plus fade, 0.3s |
| Bar width changes (Best sellers) | `transition: width .5s ease` |
| Chart period switch | re-key the chart block so it fades in with the page enter animation |
| Scroll areas | `scroll-behavior: smooth`, `overscroll-behavior: contain`, hidden scrollbars on touch, `-webkit-overflow-scrolling: touch` |
| Switches | knob slides with `justify-content` change, 0.18s |

Hover styles must be wrapped in `@media (hover: hover)` so iPad and iPhone never get sticky hover states.

## 6. Accessibility

- Tap targets at least 44x44 (row actions are 32 to 36px tall but the whole row is at least 44px and the button has extra padding).
- Text contrast at least 4.5:1. Honey `#B88A3E` is never used for text on light backgrounds; use `#8A5F14` for honey colored text.
- Status always has a word, not just a color.
- Every icon-only button has `aria-label`. Segmented controls and chips use `aria-pressed`. Nav uses `aria-current="page"`.
- Charts get an `aria-label` on their section and a visually hidden summary sentence (for example "Sales this week $660, up 18% from last week").
- Focus ring: 2px `--focus-ring` (`#4A5530`) with 2px offset, visible on keyboard focus only (`:focus-visible`).
