# 04. Screens

Each page is one content component used on all devices. Screenshots for every page are in `screenshots/` (`ipad-*.png`, `iphone-*.png`). The exact markup is in `design-source/PageBody.dc.html`, one `<!-- PAGE -->` block per page. All data shown is sample data: wire each item to the store as listed under "Data".

Global behaviour for every page:

- Header per `02-layout-and-navigation.md`.
- Page content fades and slides in (6px, 0.3s) when the page changes.
- Empty states: one calm sentence plus the page's main action. Example: Orders with nothing open shows "No open orders. Ordering is open until Wed 11 AM." Never show an empty table.
- Loading: show the header right away and skeleton rows (`--linen-100` blocks, radius 6px, gentle 1.2s opacity pulse) in the shape of the real rows. No spinners in the page body.
- Errors: inline banner in `--honey-100` with `--walnut-600` text and a Try again button. Never a raw error message.

---

## Today (home)

Screenshots: `ipad-today.png`, `iphone-today.png`.

Order of content:

1. **Header.** Eyebrow "TUESDAY, DECEMBER 8" (today's date). Title "Good morning," then italic olive-700 "Bekah". Use morning before 12, afternoon before 5, evening after. Action pill: ordering status, for example "Ordering open · closes Wed 11 AM" (green dot) or "Ordering closed · opens Fri 6 PM" (muted dot).
2. **StatStrip**: Orders (open orders), Sales (this month), To bake (items to bake today and tomorrow), Pickups (upcoming this week).
3. **Morning bake banner** (only while a session is active): title "Morning bake", subtitle current state "Cinnamon rolls proofing", big countdown on the right. Tapping opens the baking session.
4. **Sales this week card** (new). Full-width card, link to Money.
   - Card: `--paper-0`, 1px border, radius 16px, padding 14px 16px 10px, hover lift.
   - Left column (fixed width, vertically centered, gap 4px): label "SALES THIS WEEK" 11px 700 .14em olive-700; amount Fraunces 32px / 26px ("$660"); trend line with a small up chevron in `--status-ready` 12px 700 ("18% vs last week", or a down chevron in `--status-danger` when down, or "Same as last week"); "Profit $469 est." 12px `--ink-600`.
   - Right (flex 1): chart 78px / 64px tall. Same smooth area plus line as the Money chart, olive, plus the honey dashed costs line. 10px dot on today's point (paper fill, 2.5px olive border, 4px soft ring). Under the chart, 7 labels: single-letter weekdays (`W T F S S M`) and "Today" last in olive-700, 10.5px 600 `--ink-400`.
   - Gap between columns 28px / 14px.
   - Data: last 7 days including today, sales per day (paid orders by pickup or paid date, same rule as Money), costs per day, profit = sales minus fees minus cost of goods.
   - `aria-label` "Sales this week, open Money".
5. **Two columns** (stack on iPhone): left "WHAT TO BAKE", right "PICKUPS".
   - What to bake: grouped by bake day ("Bake today" for Wed pickup, "Bake Wed" for Thu pickup). Group heading Fraunces 18px / 17px with the pickup hint right aligned 13px `--ink-600`. Rows: product name, quantity 20px / 18px 700, unit word ("cookies", "rolls", "loaves") in a 50px column. Tapping a row opens that recipe in Bake with the batch scaled.
   - Pickups: grid `58px / 50px | 1fr | auto`. Time Fraunces 16px / 15px with the day under it in 13px ("Wed"), name 15px 600 with items under it (ellipsis), status dot plus word on the right (Ready, Preparing, Not started). Then a grouped card with "Shopping list" (count to buy, shop-by day, estimated total right) and "To do" (first open task, count right).

Data: orders, production plan, baking sessions, shopping list, tasks, money summary.

---

## Orders

Screenshots: `ipad-orders.png`, `iphone-orders.png`, `mac-orders-with-detail-panel.png`.

1. Header: eyebrow "5 OPEN ORDERS", title Orders, ordering status pill.
2. SegmentedControl: Pickups (default, upcoming pickups grouped by day), New (not yet seen), All.
3. Day groups: heading Fraunces 18px / 17px ("Wed, Dec 9"), margin top 18px / 14px.
4. Order row: flex, gap 14px / 10px, padding 10px 0 / 9px 0, bottom divider.
   - Time column 76px / 62px, no wrap: "10:00" Fraunces 16px / 15px then "AM" 11px 700 on the same line.
   - Middle (flex 1, min-width 0): customer name 15px / 14.5px 600, items under it 13px / 12.5px with ellipsis. On iPhone the price is appended to the items line ("4 cinnamon rolls · $22").
   - iPad only: payment "Paid $58" with green dot (or "Unpaid" with warn dot).
   - Row action pill: "Mark picked up" (iPad) / "Mark done" (iPhone). Toggles to "Picked up". Show an Undo toast for 5 seconds.
   - Tapping the row (not the button) opens the order detail: on Mac the right panel, on iPad a right sheet 420px wide, on iPhone a full screen page with a back button.
5. Order detail content (Mac panel spec, reuse for sheet and phone): eyebrow "ORDER #1044" walnut, customer name Fraunces 30px, "Pickup Sat 12/13 at 9:15" 16px. Line items with quantity 22px 700 in a 34px column, name, price. Total row 17px 700. Payment note and timestamp. Customer note box (`--linen-100`, radius 12px, 15px). History list. Bottom buttons: "Mark ready" primary (flex 2, 52px, radius 14px) and "Message" secondary (flex 1).

Data: orders table, order lines, customers. Keep existing order statuses; map them to Ready / Preparing / Not started / Picked up.

---

## Bake

Screenshots: `ipad-bake.png`, `iphone-bake.png`, `iphone-baking-session-kitchen-dark.png`.

1. Header: eyebrow "2 RECIPES IN PROGRESS", title Bake, primary "New baking session".
2. "IN THE KITCHEN" section: one row per active session. 10px status dot (warn while waiting on a timer, green while working), name 15px 600, state under it ("Morning bake · proofing", "step 3 of 8"), right side the live timer or state word in 20px 700 in the dot color. Row opens the session.
3. "PRODUCTION SCHEDULE": columns per day (auto-fit, min 260px; stacks on iPhone). Day heading Fraunces, rows with product, note under it ("Dough made last night", "Shape 8:30 AM"), quantity right.

### Baking session (Kitchen Dark, `design-source/Bake.dc.html`)

Full screen, always dark (colors in `01-foundations.md`).

- Top: back chevron (44px), eyebrow "FRIDAY BAKE · 3 RECIPES" `#C7BFB0`, read-aloud button right (44px circle, `#26241F`, border `#3D3930`).
- Recipe chips row (horizontal scroll, snap): each chip shows recipe name 15px 700 and a status line with a dot ("Proofing 18:42", "Mixing", "Dough chilling"). Selected chip uses the olive accent background.
- Step progress: 8 segments, 4px tall, 4px gap. Done and current in olive accent, upcoming `#3D3930`.
- "STEP 3 OF 8" 13px 600 olive accent, "Scaled for 36 cookies" right.
- Step text Fraunces 25px, line-height 1.32.
- "FOR THIS STEP" ingredient checklist: rows 64px tall, 28px square checkbox, amount 24px 700 with unit 15px, ingredient name. Checked rows dim.
- Bottom: running timer bar (dot, "Cinnamon rolls proofing", time in `#D9AE5C`), then Back (secondary) and Next step (primary, olive accent `#B7C08F` background, dark text), both 52px tall.
- Step change animates in from the right (0.3s). Screen stays awake (Wake Lock API) while a session is open.

---

## Recipes

Screenshots: `ipad-recipes.png`, `iphone-recipes.png`.

1. Header: "4 RECIPES", Recipes, "New recipe".
2. Search field: 48px tall, radius 12px, 1.5px `--ink-400` border, search icon, placeholder "Search recipes or ingredients". Searches name and ingredient names.
3. Chips: All, Ready to bake, Drafts, Ideas, Favorites.
4. Card grid `repeat(auto-fill, minmax(200px, 1fr))`, gap 14px. Card: top 92px color band (or the recipe cover photo when one exists) with the category label in 12px 600 uppercase olive-700 at the bottom left; body with name Fraunces 19px and a line with status dot plus word ("Ready", "Testing") and yield right ("Makes 24"). Tap opens the recipe.
   - Band tints in order: `#E3E5D2`, `#EFE3CF`, `#E6DCC8`, `#F1E3DA`.

Data: recipes, categories, status, yield, cover photo.

---

## Photos

Screenshots: `ipad-photos.png`, `iphone-photos.png`.

1. Header: eyebrow, title Photos.
2. Two buttons side by side (flex 1 each, min 150px, 52px tall, radius 14px): "Take photo" primary with camera icon (opens camera via `<input type="file" accept="image/*" capture="environment">`), "Choose photos" secondary outline.
3. One gallery per product: heading Fraunces with publish status on the right (Live green, Draft changes warn, Private only muted). Tile grid per the Photo tile component, last tile is "Add photo".
4. Long-press or right-click on a tile: Set as cover, Move, Hide from website, Delete (with confirm).

---

## Planner

Screenshots: `ipad-planner.png`, `iphone-planner.png`.

1. Header: "DECEMBER 2026", Planner, "Add event".
2. WeekStrip with today selected by default. Swipe left or right on the strip changes week.
3. Agenda title Fraunces 18px ("Today, Dec 8"). Rows: time, colored bar (green bake, warn prep, walnut pickups and packaging, slate website), title and type ("Bake · 16 items"). Empty day: "Nothing planned" with a muted bar and "Day off".

Data: planner events plus generated events (bakes from production plan, pickups from orders, ordering close from website settings).

---

## Shopping

Screenshots: `ipad-shopping.png`, `iphone-shopping.png`.

1. Header: "SHOP BY WEDNESDAY", Shopping, "Record purchase" (opens the purchase form, see `05-money-and-cogs.md`).
2. Summary line 16px `--ink-600`: "5 to buy · about $42 · grocery store and packaging". The count updates as items are checked.
3. Groups by store (SectionLabel with store name). Rows: round checkbox, name 15px 600 with need line under it ("Need 5.8 kg · have 3 kg"), amount to buy on the right ("2 × 5 lb").
4. Checking an item asks once (bottom sheet): "Add to inventory? 2 × 5 lb bread flour, $12.98" with price field prefilled from the last purchase. Saving logs a purchase, which updates inventory and costs.

---

## Inventory

Screenshots: `ipad-inventory.png`, `iphone-inventory.png`.

1. Header: "INGREDIENTS AND PACKAGING", Inventory, "Count stock" (opens a quick count mode: one item at a time, big number input, Next).
2. Chips: All, Low, Count needed.
3. Table: header row 12px 600 uppercase. Columns `1fr 84px 84px 96px` on iPad and `1fr 52px 60px 62px` on iPhone: Ingredient (one line, ellipsis), Have, Needed (for planned bakes), Status (dot plus Good / Low / Count). Numbers right aligned, tabular.
4. Tapping a row opens the ingredient: stock, unit, current average cost, latest price, purchase history, which recipes use it.

---

## Website

Screenshots: `ipad-website.png`, `iphone-website.png`.

1. Header: "MADEBYBEKAH.COM", Website, "Preview site" (opens the public site in a new tab).
2. Ordering card: radius 16px, padding 18px, `--olive-100` when open (`--paper-0` when closed). Fraunces 24px "Ordering is open" / "Ordering is closed", sub line "Closes Wed 11 AM · 22 items left" / "Opens again Fri 6 PM". Switch on the right. Turning ordering off asks for confirmation.
3. Two columns: "ON THE MENU" (each product with price and "8 of 36 left", switch to show or hide) and "PICKUP WINDOWS" (day plus time range) then "CUSTOMER EMAILS" (Ordering is open: Sent; Last call: Scheduled).

Never show the pickup address on this page or on the public site.

---

## Money

Screenshots: `ipad-money.png`, `iphone-money.png`. Full math in `05-money-and-cogs.md`.

1. Header: "SALES, COSTS AND PROFIT", Money, "Download CSV".
2. Period SegmentedControl: 7 days, 30 days, This month (default). Everything below re-animates when the period changes.
3. Top row: ProfitHero ("$514", "71% kept", trend vs the previous period) plus StatTiles Sales, Cost of goods, Card fees.
4. "Sales and costs" AreaChart.
5. Two cards side by side (stack on iPhone): "Where each dollar went" donut and "Best sellers" bar list.
6. "Cost per item" card:
   - Title plus an info pill on the right: slate dot "Updated from your purchases" (`--slate-100` background, slate text, 12px 700).
   - Helper line 13px `--ink-600`: "Now = what is on your shelf. Next batch = at your latest prices."
   - Table columns iPad `1fr 76px 64px 84px 62px`: Item (color dot plus name), Sells for, Now, Next batch, Margin. iPhone drops "Sells for": `1fr 50px 64px 52px`.
   - Next batch shows the cost plus the change under it in 11px 700 (warn color "+$0.06", or "No change" muted).
   - Margin is a pill: 75% and up `--olive-100` / `--status-ready`; under 75% `--honey-100` / `--status-warn`; under 50% `#F3DDD6` / `--status-danger`.
7. "Prices you logged" card: last purchases. Each row: 40px date tile (month 10px 700 uppercase, day Fraunces 17px; warm tint when price went up, green tint when down), item 14px 600, detail line ("4 lb for $21.96 · Costco · rolls, chocolate chip"), right side unit price 14px 700 ("$5.49/lb") and change 11px 700 ("+15%"). Footer note in a `--honey-100` box (13px walnut): `Tell the assistant what you paid, like "Butter was $21.96 for 4 lb at Costco." Costs here update on their own.`

---

## Settings

Screenshots: `ipad-settings.png`, `iphone-settings.png`.

Grouped cards with an uppercase group label above each:

- APPEARANCE: Theme ("Bakery Light by day, Kitchen Dark at night") value "Match device" (opens Light / Dark / Match device).
- NOTIFICATIONS: New orders, Baking timers, Pickup reminders (switches).
- BAKERY: Pickup location "Shared after an order is placed" value "Private"; Business name value "Homemade by Bekah".
- ACCOUNT: Signed in (name) value "Sign out"; Advanced "Connections and troubleshooting for Blake" value "Open" (integration status, ChatGPT connection, diagnostics live here, out of Bekah's way).

Rows: min height 46px / 44px, padding 0 16px, title 15px 600 with description under it, right side switch or value in 15px 600 `--olive-700`.

---

## More (iPhone only)

Screenshot: `iphone-more.png`. Spec in `02-layout-and-navigation.md`.
