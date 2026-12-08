# 06. Acceptance checklist

Local acceptance covers iPhone 390×844, iPad landscape 1180×820, iPad portrait 820×1180, and Mac 1440×900. See `IMPLEMENTATION_REPORT.md` for the review evidence and the remaining hosted checks.

## Navigation

- [x] All 11 pages are reachable on every device. iPad and Mac sidebars show Main (Today, Orders, Bake, Recipes, Photos) and Business (Planner, Shopping, Inventory, Website, Money, Settings).
- [x] iPhone tab bar: Today, Orders, Bake, Recipes, More. More lists Photos, Planner, Shopping, Inventory, Website, Money, Settings with live summaries.
- [x] Business pages on iPhone show a "More" back button, and the More tab stays highlighted.
- [x] Browser and gesture back work everywhere (History API).
- [x] Badges show real counts and hide at 0.
- [x] Resume baking shows only during an active session, never wraps text, and the timer counts down live.

## Look and feel

- [x] Only colors from `brand/tokens.css` and `tokens/redesign-tokens.css`. No stray hex values in components.
- [x] Fraunces for titles, day headings, big numbers and times; Source Sans 3 for everything else. Numbers are tabular.
- [x] Type sizes match the Regular and Compact columns in `01-foundations.md`.
- [x] AM/PM sits on the same line as the time in Orders and is smaller.
- [x] No text overflows a button, pill or segment ("Saturday pickups" on Mac stays inside its segment).
- [x] One primary olive action per screen.
- [x] Status always shows a dot and a word.
- [x] Side-by-side screenshots match the PNGs in `screenshots/` closely (layout, spacing, hierarchy, colors).

## Motion

- [x] Page enter animation (fade plus 6px slide, 0.3s) on every navigation.
- [x] Press scale on all tappable things, hover tint only on pointer devices.
- [x] Charts and bars animate in; period switch re-animates.
- [x] With `prefers-reduced-motion: reduce`, nothing moves or scales.
- [x] Scrolling is smooth, no scroll chaining from inner scroll areas to the page, no visible scrollbars on touch devices.

## Pages

- [x] Today: stat strip, Morning bake banner, Sales this week card (links to Money), What to bake, Pickups, Shopping list and To do card.
- [x] Orders: Pickups / New / All, day groups, Mark picked up with Undo, order detail (panel on Mac, sheet on iPad, page on iPhone).
- [x] Bake: in the kitchen, production schedule, Kitchen Dark session with steps, ingredient checklist, timers, wake lock.
- [x] Recipes: search, chips, card grid.
- [x] Photos: take and choose, galleries with publish status.
- [x] Planner: week strip, agenda, swipe between weeks.
- [x] Shopping: grouped list, checkboxes, record purchase sheet.
- [x] Inventory: chips, table that fits at 390px with no wrapping names, quick count mode.
- [x] Website: ordering switch with confirm, menu switches, pickup windows, emails. No pickup address anywhere.
- [x] Money: period control, profit hero, tiles, area chart, donut, best sellers, cost per item, prices you logged, CSV export.
- [x] Settings: Appearance, Notifications, Bakery, Account, Advanced for Blake.
- [x] Every page has a loading skeleton, an empty state and an inline error state.

## Data and COGS

- [x] No sample names, numbers or prices ship. Everything comes from the store.
- [ ] `log_purchase` and `get_costs` work from the hosted ChatGPT connection. The local operation and migration tests verify preview, confirmation and workspace authorization. The hosted OAuth exchange and tool call need the owner's signed-in staging rollout.
- [x] Costs now and next batch update right after a purchase is saved.
- [x] Past profit does not change when prices change later (cost snapshot on order lines).
- [x] Money math uses `decimal.js`.

## Quality gates

- [x] `npm run typecheck`, `npm test`, `npm run build` and `npm run test:e2e` pass.
- [x] New Playwright tests: navigation to every page on the three viewports, no horizontal scroll at 390px, Money period switch, Mark picked up and Undo.
- [x] Local Today accessibility improved from 96 to 100 in Lighthouse. The manifest and offline reload pass in Playwright. Lighthouse no longer reports a PWA score.
- [x] Existing recipe import, ChatGPT recipe sync, photos and auth pass local regression coverage. The live service connections require the hosted smoke test noted in the report.
