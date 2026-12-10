# 02. Layout and navigation

One codebase, three shells. The page content is the same component everywhere (see `design-source/PageBody.dc.html`), rendered with `compact = true` on phones. Only the frame around it changes.

## Breakpoints

| Shell | Width | Frame used in the design | What changes |
|---|---|---|---|
| iPhone | under 700px | 390x844 | Bottom tab bar, More menu for business pages, floating Resume baking bar, compact type scale |
| iPad | 700px to 1279px | 1180x820 (landscape). Portrait 820 wide must also work | 216px sidebar with every page, regular type scale |
| Mac | 1280px and up | 1440x900 | 248px sidebar. Orders uses a list plus a 380px detail panel (designed). All other pages render the same regular page content as iPad inside the Mac shell, centered with a max content width of 1100px |

Use container width, not user agent. Respect `env(safe-area-inset-*)` on all edges (PWA in standalone mode on iPhone and iPad).

## Page list and routes

There are 11 pages plus More on phone. Every page must be reachable on every device. This was the main bug in the current build: business pages were missing on iPad and iPhone.

| Group | Page | Icon (lucide) | Badge |
|---|---|---|---|
| Main | Today | `House` | none |
| Main | Orders | `ShoppingBag` | open order count |
| Main | Bake | `CookingPot` or `ChefHat` | none |
| Main | Recipes | `BookOpen` | none |
| Main | Photos | `Camera` | none |
| Business | Planner | `Calendar` | none |
| Business | Shopping | `ShoppingCart` | items left to buy |
| Business | Inventory | `Package` | low plus count-needed items |
| Business | Website | `Globe` | none |
| Business | Money | `Banknote` | none |
| Business | Settings | `Settings` (sun style cog) | none |

Badges are plain numbers in 13px 600 `--ink-600`, right aligned. Hide the badge when the count is 0.

## iPad shell (`design-source/IpadApp.dc.html`)

```
+----------------+---------------------------------------------+
| logo           |                                             |
| Today          |  Page content (scrolls)                     |
| Orders     5   |                                             |
| Bake           |                                             |
| Recipes        |                                             |
| Photos         |                                             |
|                |                                             |
| BUSINESS       |                                             |
| Planner        |                                             |
| Shopping   5   |                                             |
| Inventory  3   |                                             |
| Website        |                                             |
| Money          |                                             |
| Settings       |                                             |
|   (flex gap)   |                                             |
| [Resume baking]|                                             |
+----------------+---------------------------------------------+
```

- Sidebar: 216px wide, `--linen-100` background, 1px `--line-200` right border, padding 18px 12px 16px, items stacked with 2px gap. Never scrolls on a 820px tall screen; if it would, the item list scrolls and the Resume button stays pinned.
- Logo: horizontal primary logo (`Brand Design System/assets/Logos/hb-horizontal.svg`), 168px wide, margin 2px 8px 16px.
- Nav item: full width button, height 42px, padding 0 10px, radius 10px, gap 12px, 20px icon stroke 1.75, label 15px 600.
  - Active: `--paper-0` background, `--olive-700` text, shadow 1, `aria-current="page"`.
  - Inactive: transparent, `--ink-900` text, hover `--linen-100` darker tint on pointer devices.
- "BUSINESS" group label: 12px 600 uppercase .14em `--ink-600`, margin 14px 10px 6px.
- Main content: `flex: 1`, own scroll container (`.hb-scroll` behavior from foundations). Page header is not sticky.
- Resume baking (only when a baking session is active): see below.

## iPhone shell (`design-source/PhoneApp.dc.html`)

- Content scrolls between the status bar and the floating Resume bar. Top padding 44px plus safe area.
- Tab bar: 78px tall (including 22px bottom safe-area padding in the design; use `env(safe-area-inset-bottom)` in code), `--paper-0` background, 1px `--line-200` top border, 5 equal tabs: Today, Orders, Bake, Recipes, More.
  - Tab: 22px icon, 11px 600 label, 3px gap. Active `--olive-700`, inactive `--ink-500`.
- More tab opens the More page: a single rounded card (`--paper-0`, 14px radius, 1px border) with one row per business page plus Photos: Photos, Planner, Shopping, Inventory, Website, Money, Settings.
  - Row: min height 44px, padding 0 16px, 34x34 icon tile (`--olive-100` background, `--olive-700` icon, radius 10px), title 14.5px 600, one-line live summary below (12.5px `--ink-600`), olive-300 chevron on the right.
  - Summaries are live: "5 to buy", "2 low, 1 to count", "Ordering open", "$724 this month", etc.
- Any page opened from More shows a back button at the top left: chevron plus "More", 15px 600 `--olive-700`, 40px tall. While on a business page the More tab stays highlighted.
- Swipe from the left edge goes back (native PWA feel). Use the History API so the hardware or gesture back works.

## Mac shell (`design-source/Mac.dc.html`)

- Sidebar 248px, padding 22px 14px, logo 190px wide. Same groups and items as iPad, item height 40px, label 15px 600.
- List pages show a list (flex 1) and a 380px detail panel (`--paper-0`, 1px left border, padding 26px). Selecting a row swaps the panel content with a 0.25s slide-in from 10px right.
- Page header on Mac: eyebrow (one line, `white-space: nowrap`), Fraunces 36px title, segmented filter (never wraps: `white-space: nowrap; flex: none` on each segment), 160px search with a ⌘K hint. Header padding 26px 32px 16px, bottom border.
- Table header row: 12px 600 uppercase .12em `--ink-600`. Rows are buttons: selected row background `--olive-100`.
- Keyboard: ⌘K focuses search, arrow keys move the selected row, Enter opens it, Esc clears search.

## Resume baking control

Shown on every page whenever a baking session is running. Opens the baking session (Kitchen Dark).

| Device | Placement | Spec |
|---|---|---|
| iPad | Bottom of sidebar | min height 52px, padding 8px 12px, radius 14px, `--olive-600` background, cream text, shadow `0 6px 16px rgba(74,85,48,.25)`. Left: 32x32 rounded square (radius 10px, `rgba(250,246,236,.14)`) holding an 18px timer icon. Middle: "Resume baking" 13.5px 700 on one line, then the current step or timer name 11.5px at 80% opacity on one line. Right: timer `24:01` 13px 700 tabular. No text may wrap. |
| iPhone | Floating bar 16px from each side, 90px from the bottom (above the tab bar) | height 44px, radius 14px, padding 0 14px, 18px timer icon, "Resume baking" 14.5px 700, right side "Rolls · 24:01" 13px at 90% opacity |
| Mac | Bottom of sidebar | height 52px, radius 14px, 20px icon, "Resume baking" 700, timer on the right |

The timer counts down live from the active timer in the session. When a timer finishes, the control pulses once (scale 1 to 1.03 to 1, 0.6s) and the text changes to "Timer done". With reduced motion: no pulse.

## Page header (all pages)

```
EYEBROW (uppercase, small)                     [action pill]
Page title (Fraunces)
```

- Flex row, wraps on narrow widths, gap 14px 20px, aligned to the bottom.
- Action pill: height 44px, padding 0 18px, radius 999px, 15px 600. Three styles:
  - Status (Today, Orders): `--olive-100` background, dark text, 9px green dot with a 4px soft ring (`0 0 0 4px rgba(63,107,74,.18)`). Example "Ordering open · closes Wed 11 AM".
  - Primary (Bake "New baking session", Recipes "New recipe", Planner "Add event", Shopping "Record purchase", Inventory "Count stock"): `--olive-600` background, cream text.
  - Secondary (Website "Preview site", Money "Download CSV"): `--paper-0` background, `--olive-700` text, 1.5px `--olive-600` border.
- On iPhone the pill drops below the title when it does not fit (natural wrap).

| Page | Eyebrow | Title | Action |
|---|---|---|---|
| Today | Weekday, Month Day | Good morning, *Bekah* (afternoon/evening by time of day) | Ordering status |
| Orders | "5 open orders" | Orders | Ordering status |
| Bake | "2 recipes in progress" | Bake | New baking session |
| Recipes | "4 recipes" | Recipes | New recipe |
| Photos | Storefront and recipe photos | Photos | none (buttons in page) |
| Planner | Month Year | Planner | Add event |
| Shopping | "Shop by Wednesday" | Shopping | Record purchase |
| Inventory | Ingredients and packaging | Inventory | Count stock |
| Website | madebybekah.com | Website | Preview site |
| Money | Sales, costs and profit | Money | Download CSV |
| Settings | Preferences and account | Settings | none |
| More (phone) | Business tools | More | none |
