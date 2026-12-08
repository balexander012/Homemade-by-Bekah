# Bakery dashboard staging and handoff

## What was verified

- The live [menu](https://madebybekah.com/) loads a newer storefront script than the static Git snapshot. The [Bakery Counter](https://madebybekah.com/checkout/index.php) is a SiteGround PHP route and loads Square Web Payments SDK. A read-only request to its public config returned production mode, payment application and location IDs, product and flavor definitions, a cutoff and pickup slots.
- Its browser script tokenizes a card with Square and posts the token, item quantities, box allocations, jar flavors, pickup instant, buyer name and buyer email to the SiteGround payment route. The response exposes a customer-facing order ID, message and pickup instructions. The current PHP handler was inspected read-only in SiteGround. The PHP checkout reserves a slot in SQLite using the pickup timestamp, idempotency key and a cart hash. It creates a Square Order, compares the Square total with its calculated amount, then submits a Square Payment using that Square order ID and the same key. The current PHP source remains on SiteGround.
- A live Sandbox trace on December 7 confirmed a simulated $10 six-cookie box with a 4/2 flavor split. Square recorded the line-item flavor note, the test recipient and a 15-minute pickup starting December 12 at 1:45 p.m. Eastern. The completed Payment pointed to the same Order and included the configured application and location identity. The Order tender linked back to that Payment. There was no Payment reference_id. The draft's UUID-linked ingestion does not yet consume this existing checkout channel. Read the Square Order and its Payment together and verify the application and location before admitting the order to the dashboard. Use the explicit /pickup-fix-sandbox/index.php path for this test checkout.
- The separate Next.js application uses Supabase for auth, workspace records, recipe versions, approvals and photos, with Vercel for hosting. This branch adds commercial orders to the same dashboard and database. Neither the dashboard nor the recovery process relies on AgentHub.

## Staging checklist

1. Keep a sanitized copy of the current SiteGround PHP checkout for the staging patch. The successful Sandbox trace established the order and payment relationship, item and flavor quantities, server-calculated amount and pickup time. Still trace a Square Sandbox refund and explicit fulfillment cancellation before relying on their production handling. Keep credentials and customer records outside Git or iCloud.
2. Use a separate staging Supabase project and a staging Vercel preview. Apply the app migrations, provision a bakery workspace with one test member, then set the Supabase URL, publishable key, `BAKERY_WORKSPACE_ID` and server key in the app’s server environment. Set `NEXT_PUBLIC_BAKERY_DASHBOARD=1` for staging. Use the real account only after staging approval. Set the application and storefront HTTPS origins explicitly. The server key is needed for service-only RPCs. Ordinary accounts and existing assistant tokens cannot call those RPCs.
3. Use a dedicated Square Sandbox token and location. Set `BAKERY_SQUARE_MODE=sandbox` and the exact staging webhook URL and signature key. Subscribe to payment and refund created/updated events. Test the signed webhook and direct reconciliation on the same capture, retry it, force the worker to recover a missed event, and reconcile a refund. The webhook fetches canonical payment data and requires the configured location and checkout reference. The scheduled worker pages updated payments from a durable checkpoint with a one-hour overlap. Copy the checked-in schedule template from `docs/bakery-staging-worker.yml` into `.github/workflows/` using a GitHub credential with workflow access, or use your approved staging scheduler. Set the staging URL and token only after deploying the staging route. Invoke the route manually for the acceptance run.
4. Integrate the website branch with the **actual** staging PHP handler, following its checkout contract. Keep live window writes disabled until every enabled purchase path checks the same ledger before charging. Confirm legacy order and payment references. Test the server-authoritative total with sales quantities, box and jar modifiers, taxes or fees, if any. Confirm stable Square retries and recovery after a lost response. Imported orders can appear on Today without taking over live checkout, once their authentic order/payment references are known.
5. Stage one exact product and pickup window first. Run a paid order, declined/unpaid order, repeated webhook, an order with a partial monetary refund and separate item cancellation, a full refund, and two simultaneous last-item and last-slot attempts. Sell out an item already in a cart and confirm checkout declines it before payment. Close and open a different window to verify that sellout state stays on its original window. Confirm the current SiteGround menu uses the matching no-cache feed and fails closed if the feed fails. Run the Friday production and Saturday pickup flow on signed-in phone, tablet and desktop.
6. Set up a bakery-owned Resend account with a dedicated **staging-only** segment and test recipients. Enable subscriptions and broadcasts separately, verify a sending identity/subdomain if needed, keep the existing iCloud MX records, and use the bakery inbox as Reply-To. Keep marketing consent separate from receipts. Confirm the emailed signup link and test the Resend unsubscribe link with a test recipient. Verify that a repeat signup does not reset a global opt-out. Run open without email, open & notify, repeat the worker, close before send, simulate provider refusal, and check recovery for an ambiguous send. Check that retries never create two sent broadcasts.
7. Set the staging recipient and owner user ID for paid alerts. Deliver through a supported enrolled Home Screen/browser device or the configured email fallback. Verify the lock screen has generic text, tapping opens the private order, and replay sends no second alert. Enable no live DNS, recipients, private credentials or publication until approved.

See [.env.example](../.env.example) for the variable names. External switches default off. Local-only preview builds use `NEXT_PUBLIC_LOCAL_DEMO=1` and `NEXT_PUBLIC_BAKERY_DASHBOARD_DEMO=1`. Never configure those demo flags on production.

## SMS activation and recovery

Apply migrations 016 and 032 in the same environment as the worker. Test the send preflight with an expired lease, a changed or closed order window, a sold-out menu, and a STOP message received after a job is claimed. The worker retries failures before provider submission and Twilio HTTP 429 responses. It leaves ambiguous submissions in review for a signed status receipt or a provider lookup.

Before enabling customer SMS, select an approved Twilio Messaging Service and obtain any registration required for its sender. Verify the public opt-in wording, privacy terms, business identity and authorized test number. Configure Advanced Opt-Out or the approved sender's supported keyword callback for START, STOP and HELP. The provider must POST to the exact `BAKERY_SMS_WEBHOOK_URL`, including the worker's job query for status callbacks. Store credentials in the server environment and keep the sender verification, signup and marketing switches off until the corresponding configuration is verified. Email consent is independent.

With an approved test recipient, verify the initial request and START confirmation, then schedule one opening message. Confirm the provider receipt and test STOP before a second scheduled message. Verify HELP, delivery failure, quiet hours in Eastern time and sold-out suppression. This workflow sends window announcements. Transactional pickup SMS remains a separate feature. [Twilio Advanced Opt-Out](https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out) · [Twilio 429 behavior](https://www.twilio.com/docs/api/errors/20429)

## Checkout and operations behavior

- Supabase owns windows, stable sellable variant IDs, prices in cents, quantities and pickup slots after the PHP cutover. One window can be marked open per bakery. Changes to future windows are isolated. A pending customer cart has no allocation until checkout reserves it.
- A 10-minute hold is safe to expire before payment begins. A submitted payment is held until Square confirms a terminal result. An unknown result stays visible for review and keeps capacity reserved. The PHP handler must reuse the same order reference, immutable body and Square idempotency key after an uncertain response. An operator must confirm the attempt with Square and the checkout ledger before manual recovery. The missing PHP handler determines the correct mechanism for that recovery. New windows open without inheriting last week's sold-out flags.
- A partial refund keeps the original bake quantities and flags a review. A full refund leaves the paid list and also flags review. Confirm actual canceled quantities explicitly. A confirmed courtesy fulfillment can return to the pickup and production plan. No quantity is inferred from refunded dollars. Failed, canceled and test transactions never enter normal production totals. The PHP adapter can record actual fulfillment cancellation separately from monetary refunds. A pending charge remains allocated until Square resolves it.
- Orders snapshot one or more approved recipe versions and their bake units, along with packaging. Configurations without known mixed selections, recipe yields, units or packaging are flagged. Stock is a manually checked on-hand amount. The read-only shortage calculation never mutates stock during sync, refresh or pickup. Use the existing guided baking view to preserve step quantities and timers.
- One paid-order job and one marketing job are permitted per respective order or window. A canceled/closed window before dispatch is skipped. Broadcasts are created as drafts and the provider ID is saved before sending. An ambiguous response is checked against that same provider record or marked for review. Review any draft with unknown delivery in Resend before taking further action. A marketing error leaves the order window independent. Provider acceptance is tracked separately from inbox delivery.

## Local verification commands

Run `npm run typecheck`, `npm test`, `npm run build` and `npm run test:e2e`. For real parallel database tests, point `BAKERY_TEST_DATABASE_URL` to a fresh disposable localhost database named `bakery_test`, then run `node tests/bakery-concurrency.mjs`. This also runs with standalone PostgreSQL 17 and two independent connections.

## Future authorized assistant connection

The existing MCP access has zero new shop permissions. A future owner-approved grant can expose read-only upcoming pickups, paid-order counts and shortages with private details minimized. A separate short-lived write scope may perform an explicitly approved sellout/reopen using the same dashboard handler, exact workspace/window/variant IDs and expected revision. Reject ambiguous labels and write an actor-attributed audit entry. Read the public feed afterward. A future after-cutoff task can report actual shortages or pickup exceptions and draft replies for approval. SMS, assistant monitoring and automated replies are off.

[Square webhook signatures](https://developer.squareup.com/docs/webhooks/step3validate) · [Square payment reconciliation](https://developer.squareup.com/reference/square/payments-api/list-payments) · [Resend Broadcasts](https://resend.com/docs/api-reference/broadcasts/create-broadcast) · [Resend email idempotency scope](https://resend.com/docs/dashboard/emails/idempotency-keys)

## Existing checkout reconciliation

Apply both bakery migrations in staging. Set `BAKERY_SQUARE_CHECKOUT_APP_ID` to the checkout application ID from the Square payment record for this environment, alongside its location and mode. The worker can now import this checkout's completed payments without a UUID reference. It checks the linked Square order, exact tender, total, location, checkout application and scheduled pickup; flavor notes are retained verbatim. Items still require approved recipe mappings for bake-unit scaling. Enable `BAKERY_SHOW_SANDBOX_PICKUPS=1` on the staging preview to inspect reconciled test orders on Today. Those orders remain outside production totals and alerts. Leave the current SiteGround checkout in place during this sync test.

## Square reconciliation release

Apply migrations `202612070004` through `202612070006` in staging after verifying the hosted schema. Set `BAKERY_PREVIEW_SUPABASE_ORIGIN` to the exact isolated Preview Supabase origin. Set `BAKERY_SQUARE_MERCHANT_ID` to the merchant of that environment and subscribe the exact signed webhook URL to payment, refund, order and available fulfillment updates. Enable `BAKERY_ENABLE_SQUARE_WORK_QUEUE=1` only after verifying the migration and the signed fixture flow.

The webhook durably accepts a scoped receipt, then a worker fetches the current Square records. Duplicate events are harmless. Today shows last payment coverage, the webhook receipt timestamp and retryable exceptions. The worker checks linked scheduled pickups even when only the order changed, and an approved scheduler can POST to the authenticated worker every 15 minutes. Prefer the existing SiteGround Cron facility or an approved Supabase Cron configuration. Keep any worker token in the private SiteGround configuration or Supabase Vault. The endpoint requires a matching `BAKERY_WORKER_TOKEN`. Do not copy staging tokens or test subscriber data into Production.

In staging, verify two independent worker runs and an empty-to-paid flow with the dashboard closed. Move a pickup in Square, cancel it, and separately issue a Sandbox refund with the pickup retained. Verify order-version replay, test-mode separation, and the live SiteGround slot ledger independently. A finished payment scan does not imply every queued case succeeded.

## Manual orders

Apply migration `202612070021_manual_orders.sql` before enabling manual order writes in isolated staging. The Orders screen needs `BAKERY_ENABLE_ORDER_HISTORY=1`, `NEXT_PUBLIC_BAKERY_ORDER_HISTORY=1`, and `BAKERY_ENABLE_MANUAL_ORDERS=1`. If an older database has already recorded code beyond migration 020, compare the actual definitions and migration history first.

Use **Add manual order** for a phone, text, social media, or in-person order. Enter the actual placed and pickup times in Eastern time, quantities, prices, and confirmed tax if known. Use **Confirm for production** only after accepting the order. A confirmed unpaid order appears in the bake plan with payment due. Map its items to approved recipes and packaging the same way as Square pickup items.

Use **Record payment received** after verifying the actual cash or external receipt. The amount must match the order total. An external payment needs a reference and can only be recorded once in the workspace. This records a finance entry and updates the order. It does not submit a payment to Square. Rescheduling updates the bake and pickup dates. Canceling fulfillment retires the remaining demand and keeps the original payment entry. Record any external refund separately.

Migration `202612070023_shared_pickup_capacity.sql` shares available item quantities and pickup times across confirmed manual orders and storefront bookings using the App ledger. Enable `BAKERY_ENABLE_SHARED_PICKUPS=1` alongside manual orders after applying that migration in staging. Choose the storefront ordering window, an available pickup, and the exact storefront product for each line. Keep custom flavor quantities on the item and check its recipe mapping in Today.

A staff draft can be saved before production confirmation. Confirming it or recording payment rechecks availability. Rescheduling holds the original booking until the new time and products are verified. If a Square update attempts to move an imported pickup into a full slot, review the conflict before accepting the change in the App. The SiteGround checkout must use the App ledger before it can enforce these shared rules.

## Customer records

Apply migration `202612070022_customer_directory.sql` in staging before enabling the directory. Set `BAKERY_ENABLE_CUSTOMERS=1` and list the user IDs authorized for customer records in the server-only `BAKERY_CUSTOMER_MANAGER_IDS` setting. The Orders screen exposes Customers only to approved users in the configured workspace. Customer responses are private and never cached.

## SiteGround Square order binding

Apply migrations 021–024 in order in the isolated staging database before enabling the staged SiteGround authority. With `BAKERY_ENABLE_ORDER_WINDOWS=1` and `BAKERY_ENABLE_STRUCTURED_CHECKOUT=1`, the private checkout bridge reserves the quote and pickup, creates the Square Sandbox Order, and calls `begin_square` with both references. The App reads the Order from Square and checks its location, total, fulfillment, and each quoted variation, quantity, price, and flavor note before giving permission to charge. Set `BAKERY_SQUARE_CHECKOUT_APP_ID` and `BAKERY_SQUARE_LOCATION_ID` to the corresponding Sandbox application and location.

The private `bound_status` call recovers a verified receipt after a lost HTTP response. The App reconciliation worker needs to verify payment or cancellation if a response is lost. A verified payment refund and a verified pickup cancellation are separate events. Square Sandbox orders appear in the staging test-order section of Today when `BAKERY_SHOW_SANDBOX_PICKUPS=1`. Use the sign-in-gated checkout and verify a card decline, lost response, reschedule, cancellation, refund, and rebooking before using this authority for live orders.

## Match recipes to a paid cookie box

Apply migration 025 in Staging. The Square import records the verified cookie counts per flavor. It can restore missing counts on an existing pickup when the original Square line IDs, labels and quantities still match. Today displays a recipe choice for each ordered flavor and one carton per box. For a new mapping, the kitchen chooses a tested, preferred recipe with an exact yield. Batches use the recipe saved on the order, even after the kitchen prefers a newer version.

When Square cannot verify the flavor counts, the order stays visible and the box waits for review without adding guessed ingredients. Correcting an incomplete old mapping records the earlier mapping in the private audit. Verify both recipes and a packaging definition before mapping a live box.

## Plan mini jars with measured dough

Apply migration 026 in Staging. When the ordered jar flavor is verified, Today asks the kitchen to select that flavor's production recipe, enter the actual cookies packed per jar and choose the jar used. It counts one jar for each sales unit. The packing count stays on the approved order mapping.

In a recipe revision, use **Measured dough yield** to record the full raw dough weight with mix-ins and the raw dough weight per piece. Save and prefer the tested version. The recipe retains its observed finished-yield range. Ingredients for a target number of pieces scale from the measured weights. The shopping estimate, batch inventory and guided bake use the same calculation. Use the measured weight of the selected flavor's recipe when planning a single-flavor jar.

## Share one dough recipe across flavors

Apply migration 028 before deploying the shared-recipe workflow. Save a tested master dough and make it the preferred version. For flavors that use dough by weight, enter the measured full raw batch weight on the master recipe. In each flavor recipe, add a dough line and select the master under **Use a linked recipe**. Enter the required amount in grams or as a fraction of a batch. For example, four recipes using 251.5 g from a measured 1,006 g master require one batch. Check the master formula and weighed yield before linking recipes from the review queue.

The shopping list and batch reservations expand the saved master recipe into raw ingredients. The prep schedule includes work for the master, and **Bake → Prep → Shared recipe batches** combines the amounts and shows the scaled instructions. Record actual consumption by raw ingredient when finishing a production batch. New edits keep using the linked historical version until you deliberately choose a newer one.

## Pack orders from counted supplies

Apply migration 029 in Staging before enabling `BAKERY_ENABLE_ORDER_PACKING=1` with Inventory enabled. Set up each container, lid, label or ribbon as its own packaging item. Use the exact name and unit or an approved conversion in Inventory. In **Today → Pickup schedule → Edit packaging**, specify how much of each supply one sales unit uses. A mixed box or jar keeps one primary container for every unit sold. Existing orders keep their own mapping when a future sale uses a different configuration.

After packing, open **Pack order** and confirm the actual quantities used. Recording deducts physical stock once per order and removes its supplies from the shopping forecast. With approved values, the inventory ledger records packaging cost at the time of use. **Orders** keeps the quantities and cost snapshot. If refunded quantities change after packing, review the recorded supplies and resulting stock in Inventory before making any physical adjustment.

## Follow remaining production and grocery demand

Apply migration 030 before deploying the updated Planner and Inventory. Open **Today → Open production plan** and approve the amount for a planned batch. After guided baking, **Review batch inventory and yield** returns to the linked batch. Confirm what was used and enter the measured yield and units lost. Unused reservations release when usage is recorded.

Today shows how much is baked, in progress, planned, and still to plan. Grocery demand uses the scheduled batch date, with preparation lead time. A finished batch counts only its usable yield, so losses still create demand. Stock counts and this demand are read together. A reservation already represented in the grocery demand is counted once.

If pickup timing or quantity changes, review existing batches in Planner. Move or cancel planned work that no longer fits, then choose **Confirm reviewed batches**. If a finished batch produced more good units than expected, review any remaining planned work before it starts.

## Review actual material costs

Apply migration 031 before deploying the owner’s material cost reports. Enable inventory costing and approve the moving weighted average method. Enter verified opening stock values and receipt costs. Planner shows cost for a batch with recorded ingredient usage. Cost per usable unit divides recorded ingredient cost by actual yield after waste.

Order details show actual material totals once completed batches cover the mapped order quantities and staff have recorded the packaging used. An order with unmatched yield, missing costs, or a quantity change can still show recorded consumption. In **Sales and costs → Recorded material costs**, review the batch and order lists or download their CSV. Batch dates use completion or recorded usage. Order dates use pickup.

An order links automatically when a verified production Square record provides an exact customer ID. Orders with missing or conflicting provider IDs require a reviewed link. Use a customer record only after checking the available contact and order information. Orders that share a name stay separate until an authorized person links them. Consent status comes from the corresponding signup record. Creating, opening or updating a customer record does not subscribe anyone.

Use customer contact information only for order operations unless there is separate recorded consent. Use the provider and authorized business processes to review correction or deletion requests. Review the related order, payment, fulfillment and communication records before any irreversible change. Source records and their audit evidence have independent retention requirements. No automatic customer purge is configured.
