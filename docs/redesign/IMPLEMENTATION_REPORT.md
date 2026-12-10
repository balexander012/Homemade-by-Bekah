# Homemade by Bekah redesign implementation

The kitchen notebook redesign is on `feature/kitchen-notebook-redesign`, based on the previous product-design branch. The app keeps the existing Next.js, React, Tailwind, Supabase, Lucide and Decimal stack. It uses the existing workspace and never needs a second copy of the recipes, orders, photos or stock.

## Owner review before release

- Review the side-by-side screenshots and approve the signed-in staging rollout. The local checks use isolated accounts and fictional test records. Hosted Supabase, provider credentials, Square operations and public photo publishing require a staging smoke test with the real integrations.
- Ingredient prices, approved ingredient conversions and verified production yields still come from the bakery. The app labels incomplete costs and asks for missing purchase information instead of filling it in.

## Implemented

| Area | Result |
| --- | --- |
| Design foundations | Added the notebook tokens after the existing brand tokens. Retained bundled Fraunces, Source Sans 3 and the approved logos. Added the shared primitives, compact context, focus, pointer behavior and reduced-motion handling. |
| Navigation | Shared page components run under a phone tab bar plus More, a 216px iPad sidebar, and a 248px Mac sidebar. All 11 destinations have routes. Order details use a phone page, iPad sheet and Mac panel. Browser history and the live Resume baking control use persisted session state. |
| Kitchen | Today shows ordering status, real order and bake counts, sales, timers, grouped bakes, chronological pickups, shopping and tasks. Orders adds pickup filters and the five-second Undo. Bake reads saved sessions and production batches. Kitchen Dark includes a step ingredient checklist and the existing wake lock and baking modes. |
| Library and planning | Recipe search, status filters, version history, ingredients and photo tools remain available. Photos shows product galleries with real publication states. Planner includes the week strip, saved events, scheduled batches, order pickups and ordering cutoff. |
| Business tools | Shopping uses the same preview and confirmation path as ChatGPT. Inventory shows shortages, required quantities and quick counts. Website uses the authorized ordering and product controls with confirmation. Settings groups theme, notifications, privacy and account actions. |
| Financial reporting | Money includes period selection, profit, sales, materials, fees, the SVG charts, current and next-batch product costs, purchase history and an order line CSV. Today uses the same seven-day amounts. The existing reconciliation and cash-entry tools remain under Transaction records and accounting. |

## Migration and ChatGPT tools

`supabase/migrations/20261208173900_notebook_purchase_costs.sql` extends the current inventory movement and cost ledger. It adds purchase receipts with original units, a workspace-scoped purchase history, an order-cost snapshot at pickup and finance reporting RPCs. The purchase transaction checks the ingredient revision, saves the inventory receipt and an audit record, and updates the linked shopping line when applicable. Replaying the same confirmation uses the same purchase ID.

Production already records actual material usage and its cost when a batch is completed. Money uses these recorded costs until pickup, when the order-level snapshot is frozen. A later receipt cannot revise the frozen result. Unrecorded historical costs remain incomplete. Product costs are derived from the latest committed stock rates, approved recipe versions, and packaging mappings on each request. There is no second recipe-cost cache to invalidate.

| MCP operation | Behavior |
| --- | --- |
| `log_purchase` | Resolves a unique inventory item and converts its entered unit using standard factors or an approved conversion. Returns a signed preview before writing. Confirm the exact preview to save a receipt, stock movement and audit entry once. Totals over $500 are highlighted in the preview. |
| `get_costs` | Returns current and next-batch costs, verified menu prices when available, margins, missing inputs, ingredient balances and purchase rates. The cost tools require the authorized bakery workspace and owner finance access. |

## Intentional differences

- The layouts retain workflows the reference screens do not show, including manual orders, batch management, recurring planning, receipt exports, recipe approval and photograph publication. Secondary controls remain available in details where practical.
- Previewed photo tiles use saved galleries and approved photos. An empty gallery shows an add tile. The application does not create decorative images or sample orders for a signed-in workspace.
- Product costs remain incomplete when a Square selection needs a customer flavor allocation or when a recipe, price, packaging mapping or unit conversion is missing. CSV fields remain blank if the order has no recorded line-level price or if packaging cost cannot be allocated to its individual lines.
- Pickup reminders run while the kitchen is open and use device notification permission. New-order alerts use the existing Web Push service. Neither setting promises a deliverable notification on an unsupported device.
- The handoff includes iPhone and landscape iPad references for most pages, a Mac order-detail reference and a Kitchen Dark session reference. The portrait iPad and other Mac pages follow the shared sizing specifications.

## PR #22 review fixes

| Review item | Implementation and visual comparison |
| --- | --- |
| 1. Sales trend | Today and Money share the net sales calculation for the immediately preceding equal-length period. Both hide the trend when previous net sales are zero. The browser fixture now provides transactions to the same calculation. Today and Money captures show the resulting percentages, and the unit test covers boundaries, refunds and zero baselines. |
| 2. iPhone scroll clearance | With an active session, the workspace reserves the tab bar, Resume bar, safe area and 16px. Compared the iPhone Today capture with its reference and checked the last content edge at maximum scroll against the live controls. |
| 3. Pickup times | Today and Orders share the Eastern-time display. Today has a 58px time column, or 50px on the phone. The day sits below, while the 11px Source Sans 3 AM/PM stays on the Fraunces time line. Compared the phone and iPad Today and Orders captures. |
| 4. Orders header | The eyebrow shows the count of open orders with correct grammar. Pickups, New and All share one control. iPad and Mac have a header search field, and the shortcut hint appears on keyboard-and-pointer layouts. The options menu retains fulfillment board, filters, and prep and packing workflows. Compared the phone, iPad and Mac Orders headers. |
| 5. Mac Orders | The first visible order loads by default in the adjacent 380px panel. Explicit selection and Back still use browser history. Compared the default Orders capture with `mac-orders-with-detail-panel.png`. The app retains its order summary rows and displays actions according to fulfillment state. |
| 6. Dark wordmark | The approved reverse SVG included an olive rectangle. The app copy removes that rectangle and retains the supplied wordmark paths. Checked the wordmark against the dark app background in the new Orders capture. |
| 7. Typography and layout | The phone Money tile uses “Goods cost” on one line. Today groups the quantity with a 50px unit column. Today and Money use whole dollars for summary figures, with cents in the cost and transaction details. Mac’s Kitchen planner is now in Planner, accessible from Today’s task summary. Compared the iPhone Money and Today captures and inspected Mac Today and Planner. |

## Verification

| Check | Evidence |
| --- | --- |
| Dependency installation | `npm ci` completed with the existing lockfile. |
| TypeScript and Vitest | `npm run typecheck` and `npm test` passed on the implementation. Vitest ran 143 tests across 23 files. |
| Database migration | The local PostgreSQL harness executed the new migration in sequence. Checks covered workspace scoping, repeat confirmation, purchase audit, counts preserving the average and a later receipt leaving a picked-up order snapshot unchanged. |
| Lighthouse | Accessibility on the local Today page increased from 96 to 100 with Lighthouse 12.8.2. Its PWA category is deprecated. Playwright verifies the standalone manifest, app icon and an offline baking session reload. [Chrome Lighthouse documentation](https://developer.chrome.com/docs/lighthouse/pwa/installable-manifest) |
| Production build | `npm run build` finished successfully. |
| Playwright | 77 passed and one duplicate desktop geometry check was skipped. Coverage includes all routes and More, no horizontal overflow, purchase preview and confirmation, changing Money periods, order detail navigation, and waiting for or undoing pickup confirmation. The four viewports were 390×844, 1180×820, 820×1180 and 1440×900. |
| Screenshot review | The shared `Implementation Screenshots` folder contains 106 PNGs for the phone, both iPad orientations and Mac in Bakery Light and Kitchen Dark, with a `Side-by-side` folder comparing all 25 supplied references. `Evidence/iphone-today-bottom.png` shows the end of Today above the Resume bar. Scenario records are fictional. |
| Hosted integrations | The staging migration and signed-in checks with real Square, Supabase Storage and ChatGPT OAuth await the staging rollout. Local acceptance used isolated PostgreSQL records and a browser fixture workspace. |
