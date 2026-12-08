# 06. Acceptance checklist

The redesign is done when every box is true. Check each one on all three viewports: iPhone 390x844, iPad landscape 1180x820 and portrait 820x1180, Mac 1440x900.

## Navigation

- [ ] All 11 pages are reachable on every device. iPad and Mac sidebars show Main (Today, Orders, Bake, Recipes, Photos) and Business (Planner, Shopping, Inventory, Website, Money, Settings).
- [ ] iPhone tab bar: Today, Orders, Bake, Recipes, More. More lists Photos, Planner, Shopping, Inventory, Website, Money, Settings with live summaries.
- [ ] Business pages on iPhone show a "More" back button, and the More tab stays highlighted.
- [ ] Browser and gesture back work everywhere (History API).
- [ ] Badges show real counts and hide at 0.
- [ ] Resume baking shows only during an active session, never wraps text, and the timer counts down live.

## Look and feel

- [ ] Only colors from `brand/tokens.css` and `tokens/redesign-tokens.css`. No stray hex values in components.
- [ ] Fraunces for titles, day headings, big numbers and times; Source Sans 3 for everything else. Numbers are tabular.
- [ ] Type sizes match the Regular and Compact columns in `01-foundations.md`.
- [ ] AM/PM sits on the same line as the time in Orders and is smaller.
- [ ] No text overflows a button, pill or segment ("Saturday pickups" on Mac stays inside its segment).
- [ ] One primary olive action per screen.
- [ ] Status always shows a dot and a word.
- [ ] Side-by-side screenshots match the PNGs in `screenshots/` closely (layout, spacing, hierarchy, colors).

## Motion

- [ ] Page enter animation (fade plus 6px slide, 0.3s) on every navigation.
- [ ] Press scale on all tappable things, hover tint only on pointer devices.
- [ ] Charts and bars animate in; period switch re-animates.
- [ ] With `prefers-reduced-motion: reduce`, nothing moves or scales.
- [ ] Scrolling is smooth, no scroll chaining from inner scroll areas to the page, no visible scrollbars on touch devices.

## Pages

- [ ] Today: stat strip, Morning bake banner, Sales this week card (links to Money), What to bake, Pickups, Shopping list and To do card.
- [ ] Orders: Pickups / New / All, day groups, Mark picked up with Undo, order detail (panel on Mac, sheet on iPad, page on iPhone).
- [ ] Bake: in the kitchen, production schedule, Kitchen Dark session with steps, ingredient checklist, timers, wake lock.
- [ ] Recipes: search, chips, card grid.
- [ ] Photos: take and choose, galleries with publish status.
- [ ] Planner: week strip, agenda, swipe between weeks.
- [ ] Shopping: grouped list, checkboxes, record purchase sheet.
- [ ] Inventory: chips, table that fits at 390px with no wrapping names, quick count mode.
- [ ] Website: ordering switch with confirm, menu switches, pickup windows, emails. No pickup address anywhere.
- [ ] Money: period control, profit hero, tiles, area chart, donut, best sellers, cost per item, prices you logged, CSV export.
- [ ] Settings: Appearance, Notifications, Bakery, Account, Advanced for Blake.
- [ ] Every page has a loading skeleton, an empty state and an inline error state.

## Data and COGS

- [ ] No sample names, numbers or prices ship. Everything comes from the store.
- [ ] `log_purchase` and `get_costs` work from ChatGPT, preview first, confirm second.
- [ ] Costs now and next batch update right after a purchase is saved.
- [ ] Past profit does not change when prices change later (cost snapshot on order lines).
- [ ] Money math uses `decimal.js`.

## Quality gates

- [ ] `npm run typecheck`, `npm test`, `npm run build` and `npm run test:e2e` pass.
- [ ] New Playwright tests: navigation to every page on the three viewports, no horizontal scroll at 390px, Money period switch, Mark picked up and Undo.
- [ ] Lighthouse PWA and accessibility scores do not go down. Contrast passes AA.
- [ ] Existing recipe import, ChatGPT recipe sync, photos and auth still work.
