# Homemade by Bekah: App Redesign Handoff

This folder holds the full redesign of the Homemade by Bekah kitchen app (the Next.js PWA in `balexander012/Homemade-by-Bekah`, hosted on Cloudflare with Supabase). Codex should be able to rebuild every screen from it without the design tool.

Live design canvas (interactive prototype, every page on iPad, iPhone and Mac):
https://claude.ai/artifact/PCyGJB7amKHw9e6e4o1TEc

## Who the app is for

Bekah runs a home bakery in Greenville, SC. She uses the app in the kitchen, on an iPad propped on the counter, on her iPhone while shopping or at pickups, and on a MacBook for admin. She is not technical. Every screen must be obvious at a glance, with big tap targets, plain words and one main action per screen. Blake maintains the app.

## Design direction: "kitchen notebook"

Warm paper backgrounds, thin hairline rules, small uppercase labels with a rule line after them, big serif numbers, lists instead of boxes, one olive action per screen, status shown as a colored dot plus a word. Motion is calm and quick. The Money page is the one place that is allowed to be bold and colorful (charts, gradient hero card).

## Read in this order

| File | What it covers |
|---|---|
| `CODEX_PROMPT.md` | The prompt to paste into Codex. Start here. |
| `01-foundations.md` | Colors, type scale (regular and compact), spacing, radii, shadows, motion, accessibility |
| `02-layout-and-navigation.md` | Breakpoints, Mac / iPad / iPhone shells, sidebar, tab bar, More menu, Resume baking control |
| `03-components.md` | Every reusable piece with exact sizes and states, including the chart components |
| `04-screens.md` | Every page, section by section, with content order, sizes, interactions and data sources |
| `05-money-and-cogs.md` | Money page math, cost of goods (current vs next batch), purchase logging from ChatGPT, data model |
| `06-acceptance-checklist.md` | What "done" means, per page and per device, plus tests |
| `tokens/redesign-tokens.css` | Drop-in CSS custom properties for the redesign (extends `brand/tokens.css`) |
| `screenshots/` | 25 PNGs: every page on iPad (1180x820) and iPhone (390x844), the dark baking session, Mac orders |
| `design-source/` | The design files themselves (`.dc.html`). Exact values live here. See `design-source/README.md` |

## Screens included

iPad and iPhone: Today, Orders, Bake, Recipes, Photos, Planner, Shopping, Inventory, Website, Money, Settings. iPhone also has More (the menu for business pages) and the Kitchen Dark baking session. Mac: Orders with the detail panel (the pattern for all Mac pages).

## Important rules

- All names, orders, numbers and prices in the designs are sample data. Wire every screen to real data from the existing store. Never ship the sample values.
- The business name is "Homemade by Bekah". The only domain is madebybekah.com.
- Do not show the pickup address anywhere public. It is shared only after an order is placed.
- Keep the existing data layer, Supabase schema, auth, ChatGPT/MCP integration and recipe import working. This is a UI and UX redesign plus one new feature (cost tracking, `05-money-and-cogs.md`).
- No new UI framework. Use the existing stack: Next.js App Router, React 19, Tailwind 4, `lucide-react` icons, the brand fonts already in `public/brand/fonts`.
