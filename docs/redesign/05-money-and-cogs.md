# 05. Money page and cost of goods (COGS)

Goal: Bekah tells ChatGPT (or types into the app) what she paid for an ingredient or packaging. The app turns that into a unit cost, adds the stock to inventory, and updates two numbers for every product:

- **Cost now**: what the stock on her shelf actually cost (weighted average).
- **Next batch**: what the product will cost when she restocks at her latest prices.

Both feed the Money page, margins and the profit estimate.

Before adding anything, check the current schema and `lib/` for existing inventory, ingredient, order or purchase tables and reuse them. The local checkout only shows `recipes`, `recipe_versions`, `planner_records` and integration tables, but the live branch may have more. Follow the existing pattern: every table has `workspace_id`, row level security through `public.is_baking_member(workspace_id)`, and money is handled with `decimal.js` (already a dependency), never floating point.

---

## 1. Data model (new migration, names are suggestions)

```sql
-- What she buys
create table public.ingredients (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  name text not null,
  kind text not null default 'ingredient' check (kind in ('ingredient', 'packaging')),
  base_unit text not null check (base_unit in ('g', 'ml', 'each')),
  on_hand numeric(14,3) not null default 0,          -- in base_unit
  avg_unit_cost numeric(14,6),                        -- dollars per base_unit, weighted average of stock on hand
  latest_unit_cost numeric(14,6),                     -- dollars per base_unit from the most recent purchase
  latest_purchase_at timestamptz,
  low_threshold numeric(14,3),
  aliases text[] not null default '{}',               -- "AP flour", "plain flour"
  unique (workspace_id, name)
);

-- Every purchase she logs
create table public.purchases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  ingredient_id uuid not null references public.ingredients on delete restrict,
  purchased_on date not null,
  store text,
  pack_quantity numeric(14,3) not null check (pack_quantity > 0),   -- as she said it: 4
  pack_unit text not null,                                           -- as she said it: "lb"
  base_quantity numeric(14,3) not null check (base_quantity > 0),   -- converted: 1814.369 (g)
  total_paid numeric(12,2) not null check (total_paid >= 0),        -- 21.96
  unit_cost numeric(14,6) not null,                                  -- total_paid / base_quantity
  source text not null check (source in ('chatgpt', 'app', 'shopping_list', 'import')),
  raw_text text,                                                     -- what she typed, for audit
  created_by uuid references auth.users,
  created_at timestamptz not null default now()
);

-- How much of each ingredient one batch uses (if recipe_versions already stores parsed ingredients, derive from that instead)
create table public.recipe_costs (
  workspace_id uuid not null references public.workspaces on delete cascade,
  recipe_id uuid not null,
  cost_now numeric(12,4),          -- per sellable unit
  cost_next numeric(12,4),         -- per sellable unit
  missing_ingredients text[] not null default '{}',
  computed_at timestamptz not null default now(),
  primary key (workspace_id, recipe_id)
);
```

Products need `price` (per sellable unit), `yield` (sellable units per batch), `packaging` (ingredient id plus quantity per unit, for example one box per 6 cookies), and a stable `chart_color`. Add them to wherever products and menu items live now.

RLS: same select/insert/update policies as the other workspace tables. Purchases are insert-only from the app side; corrections are new rows with a negative adjustment or an edit that writes to `baking_audit`.

## 2. Unit conversion

Convert everything to a base unit: grams for weight, millilitres for volume, `each` for counted items (eggs, boxes, labels).

| Said | Base | Factor |
|---|---|---|
| lb | g | 453.59237 |
| oz (weight) | g | 28.349523 |
| kg | g | 1000 |
| fl oz | ml | 29.573530 |
| cup | ml | 236.588 |
| gal | ml | 3785.41 |
| dozen | each | 12 |
| pack of N, box of N | each | N |

If the ingredient's base unit is grams but she gives a volume (for example "a gallon of milk"), use a stored density per ingredient (`grams_per_ml`, default unset). If it is unset, **ask, do not guess**.

## 3. Formulas

All math with `decimal.js`. Round only for display.

**Unit cost of a purchase**

```
unit_cost = total_paid / base_quantity
```

Example: butter, 4 lb for $21.96. base_quantity = 4 × 453.59237 = 1814.369 g. unit_cost = $0.012103 per g ($5.49 per lb).

**Cost now (weighted average of stock on hand)**, updated when a purchase is saved:

```
new_avg = (on_hand × avg_unit_cost + base_quantity × unit_cost) / (on_hand + base_quantity)
on_hand = on_hand + base_quantity
```

If `on_hand` is 0 or `avg_unit_cost` is null, `new_avg = unit_cost`.

When stock is used (a baking session is completed, or a manual count lowers it), subtract the quantity from `on_hand` and keep `avg_unit_cost`. A count that raises stock with no purchase keeps the average.

**Next batch cost**

```
next_unit_cost = latest_unit_cost
```

Optional trend: when there are 3 or more purchases in the last 90 days, store `trend_pct = (latest - previous) / previous` and show it in "Prices you logged".

**Per product (per sellable unit)**

```
batch_cost_now  = Σ (recipe quantity of ingredient in base units × avg_unit_cost)
batch_cost_next = Σ (recipe quantity of ingredient in base units × latest_unit_cost)
cost_now  = batch_cost_now  / yield + packaging_cost_now  per unit
cost_next = batch_cost_next / yield + packaging_cost_next per unit
margin    = (price - cost_now) / price
```

If any ingredient has no cost yet, compute with what is known, list it in `missing_ingredients`, and show the product's cost as "~$0.98" with a small "missing butter price" note. The Money profit stays labelled "est." until no product has missing costs.

Recompute `recipe_costs` for every affected recipe whenever a purchase is saved, an ingredient is edited or a recipe version changes. This is cheap: do it synchronously in the same request.

**Money totals for a period** (7 days, 30 days, this month)

```
sales        = Σ paid order totals in the period (by pickup date; fall back to paid date)
card_fees    = Σ processor fees recorded on each payment (Stripe/Square fee field). If no fee is stored, estimate 2.9% + $0.30 per paid card order and label it "est."
cogs         = Σ over order lines (quantity × cost_now of that product at the time the order was baked)
ingredients  = portion of cogs from ingredient rows
packaging    = portion of cogs from packaging rows
profit       = sales - card_fees - cogs
kept_pct     = profit / sales
trend        = (this period's sales - previous equal period's sales) / previous
```

Snapshot `cost_now` onto each order line when the order is marked baked or picked up, so past profit does not change when prices change later.

Daily series for the charts: one point per day in the period: `sales[d]`, `costs[d] = cogs[d] + fees[d]`.

Best sellers: group order lines by product, sum revenue and quantity, sort by revenue, show margin from `cost_now`.

CSV export (Download CSV): one row per order line in the period with date, customer first name and initial, product, quantity, price, revenue, cost snapshot, fee share, profit.

## 4. Logging a purchase from ChatGPT (MCP)

The MCP server in `app/api/mcp/route.ts` registers every entry in `operations` from `lib/integration.ts`. Add two operations there.

### `log_purchase` (write)

Input (zod):

```ts
z.object({
  item: z.string().min(1),                 // "unsalted butter"
  quantity: z.number().positive(),          // 4
  unit: z.string().min(1),                  // "lb"
  total_paid: z.number().nonnegative(),     // 21.96
  store: z.string().optional(),             // "Costco"
  purchased_on: z.string().date().optional(), // defaults to today in America/New_York
  confirm: z.boolean().default(false),
})
```

Behaviour:

1. Match `item` to an ingredient by name or alias (case-insensitive, ignore plurals). If there is no clear single match, return the 3 closest names and ask which one, or offer to create a new ingredient. Never pick silently.
2. Convert the unit. If conversion needs a density that is missing, or the unit is unknown, return a question.
3. With `confirm: false`, return a preview and change nothing:
   `"Butter: 4 lb for $21.96 at Costco = $5.49/lb (last time $4.79/lb, +15%). This raises cinnamon rolls from $1.50 to $1.58 and chocolate chip cookies from $0.98 to $1.04 next batch. Save it?"`
4. With `confirm: true`, insert the purchase, update `on_hand`, `avg_unit_cost`, `latest_unit_cost`, recompute affected `recipe_costs`, write an audit row, and return the same summary as saved.
5. Reject totals over $500 for a single line unless `confirm` is true and the preview was shown (guards against typos like 2196).

Tool description for ChatGPT: "Log what Bekah paid for an ingredient or packaging. Always call once with confirm false, read the preview back to her, and only call again with confirm true after she says yes. Ask if the unit or item is unclear. Never guess a price."

### `get_costs` (read)

Returns, per product: price, cost now, next batch, margin, missing ingredients; and per ingredient: latest unit price, average cost, on hand, last purchase date. Lets her ask "what does a cinnamon roll cost me now?"

The same flow is available in the app: Shopping > Record purchase and the checkbox sheet on Shopping (see `04-screens.md`) call the same server function as `log_purchase`.

## 5. Tests (Vitest)

- Unit conversion table, including density required and unknown unit errors.
- Weighted average: empty stock, existing stock, stock used then restocked.
- Butter example above produces $5.49/lb and the right per-product deltas.
- Product with a missing ingredient price returns `missing_ingredients` and an approximate cost.
- Money totals for a fixed fixture: sales, fees, cogs, profit, kept %, best sellers order, daily series length (7, 30, days in month so far).
- Order line cost snapshot does not change after a later purchase.
- `log_purchase` preview does not write; confirm writes exactly one purchase and one audit row; ambiguous item returns choices.

Playwright: Money page renders all sections on iPad and iPhone viewports, period switch changes the numbers, no horizontal scroll at 390px.
