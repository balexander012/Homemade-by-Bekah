import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import Decimal from "decimal.js";
import { bakeryRpc, bakeryWorkspace, canViewBakeryFinance } from "./bakery-server";
import { addDays, easternDate } from "./domain";
import { IntegrationError } from "./integration";
import { loadWorkspace } from "./store";
import { calculateProductCosts, matchCostItem, moneyTotals, purchaseInput, purchaseQuantity, weightedAverage,
  type CostInputs, type CostReport, type PaidCostOrder, type PurchaseResult } from "./notebook-costs";

type Actor = { client: SupabaseClient; workspace: string; actor: string };
export function authorizeCosts({ workspace, actor }: Pick<Actor, "workspace" | "actor">) {
  if (workspace !== bakeryWorkspace() || !canViewBakeryFinance(actor)) throw new IntegrationError("Owner access is required for bakery costs.", 403);
}

async function costSources(context: Actor) {
  authorizeCosts(context);
  const [input, { library }] = await Promise.all([
    bakeryRpc<CostInputs | null>("bakery_notebook_cost_inputs", { p_actor: context.actor }),
    loadWorkspace(context.client, context.workspace),
  ]);
  if (!input) throw new IntegrationError("Workspace access is required.", 403);
  return { input, library };
}

export async function getNotebookCosts(context: Actor): Promise<CostReport> {
  const { input, library } = await costSources(context);
  return { products: calculateProductCosts(input, library), ingredients: input.items, purchases: input.purchases };
}
export async function getNotebookMoney(context: Actor, from: string, through: string) {
  authorizeCosts(context);
  const length = Math.round((Date.parse(through) - Date.parse(from)) / 86400000) + 1;
  const previousFrom = addDays(from, -length);
  const [costs, orders] = await Promise.all([
    getNotebookCosts(context),
    bakeryRpc<PaidCostOrder[]>("bakery_notebook_paid_orders", { p_actor: context.actor, p_from: previousFrom, p_until: through }),
  ]);
  const summary = moneyTotals(orders, from, through, costs.products);
  const previous = moneyTotals(orders, previousFrom, addDays(from,-1), costs.products);
  return { ...costs, summary, change: previous.sales ? new Decimal(summary.sales).minus(previous.sales).div(previous.sales).toNumber() : null };
}

type SignedPurchase = {
  id: string; actor: string; workspace: string; expires: number; item: string; revision: number; itemId: string;
  quantity: number; unit: string; cents: string; day: string; baseQuantity: string; store?: string;
  source: "app" | "chatgpt" | "shopping_list"; shoppingId?: string; summary: string;
};
function signature(encoded: string) {
  const secret = process.env.BAKERY_SUPABASE_SERVER_KEY;
  if (!secret) throw new IntegrationError("Purchase confirmation is unavailable.", 503);
  return createHmac("sha256", secret).update("notebook purchase v1:" + encoded).digest("base64url");
}
function sign(purchase: SignedPurchase) {
  const encoded = Buffer.from(JSON.stringify(purchase)).toString("base64url");
  return encoded + "." + signature(encoded);
}
function verify(token: string | undefined) {
  if (!token || !/^[\w-]+\.[\w-]{43}$/.test(token)) return null;
  const [encoded, check] = token.split(".");
  if (!timingSafeEqual(Buffer.from(check), Buffer.from(signature(encoded)))) return null;
  try { return JSON.parse(Buffer.from(encoded,"base64url").toString()) as SignedPurchase; }
  catch { return null; }
}
const money = (value: Decimal.Value) => "$" + new Decimal(value).toFixed(2);

export async function logNotebookPurchase(context: Actor, raw: unknown, source: "app" | "chatgpt" | "shopping_list",
  shoppingId?: string, rawText?: string): Promise<PurchaseResult> {
  authorizeCosts(context);
  const data = purchaseInput.parse(raw);
  const cents = new Decimal(data.total_paid).mul(100);
  if (!cents.isInteger()) return { status: "question", message: "What total did you pay, in dollars and cents?" };
  const day = data.purchased_on ?? easternDate();
  if (day > easternDate()) return { status: "question", message: "What date was the purchase made? Enter today or an earlier date." };
  if (data.confirm) {
    const signed = verify(data.preview_token);
    if (signed?.actor !== context.actor || signed.workspace !== context.workspace || signed.expires < Date.now() ||
      signed.item !== data.item || signed.unit !== data.unit || signed.quantity !== data.quantity || signed.cents !== cents.toString() ||
      signed.day !== day || signed.store !== (data.store || undefined) || signed.source !== source || signed.shoppingId !== shoppingId)
      return { status: "question", message: "Preview this exact purchase and confirm it before saving." };
    await bakeryRpc("bakery_log_notebook_purchase", { p_actor: context.actor, p_id: signed.id,
      p_data: { ...signed, rawText, oauthClient: source === "chatgpt" ? process.env.MCP_OAUTH_CLIENT_ID : undefined } });
    return { status: "saved", message: signed.summary + " Saved." };
  }

  const { input, library } = await costSources(context);
  const { item, choices } = matchCostItem(data.item, input);
  if (!item) return { status: "question", choices, message: choices?.length ?
    "Which inventory item should this purchase use? Choose an item or add a new one to Inventory." : "Add this ingredient or supply in Inventory before recording its purchase." };
  if (item.quantity === null) return { status: "question", message: `Count ${item.name} in Inventory before receiving this purchase.` };
  let baseQuantity: Decimal;
  try { baseQuantity = purchaseQuantity(item, input, data.quantity, data.unit, data.item).toDecimalPlaces(6); }
  catch (error) { return { status: "question", message: (error as Error).message }; }
  if (baseQuantity.lte(0) || baseQuantity.gt("999999999999.999999"))
    return { status: "question", message: "Check the package quantity. It is outside the supported stock range." };
  const latest = new Decimal(data.total_paid).div(baseQuantity);
  const newLatest = item.latestDate && item.latestDate > day ? item.latest : latest.toString();
  const priorPrice = item.latest && new Decimal(item.latest).mul(baseQuantity.div(data.quantity));
  const current = calculateProductCosts(input, library);
  const next = calculateProductCosts({ ...input, items: input.items.map((entry) => entry.id === item.id ? { ...entry, latest: newLatest,
    average: weightedAverage(item.quantity!, item.average, baseQuantity, data.total_paid).toString() } : entry) }, library);
  const changes = next.flatMap((product,index) => {
    const before = current[index].cost_next;
    return product.cost_next !== null && before !== null && money(product.cost_next) !== money(before)
      ? [`${product.name} ${money(before)} → ${money(product.cost_next)}${product.missing_ingredients.length ? " (partial)" : ""}`] : [];
  });
  const price = new Decimal(data.total_paid).div(data.quantity);
  const summary = `${item.name}: ${data.quantity} ${data.unit} for ${money(data.total_paid)}${data.store ? " at " + data.store : ""} = ${money(price)}/${data.unit}` +
    (priorPrice ? ` (last time ${money(priorPrice)}/${data.unit}${priorPrice.gt(0) ? ", " + price.minus(priorPrice).div(priorPrice).mul(100).toDecimalPlaces(0).toString() + "%" : ""})` : "") +
    "." + (changes.length ? " Next batch: " + changes.slice(0,8).join(", ") + "." : "") +
    (cents.gt(50_000) ? " This line is more than $500. Check the total before saving." : "");
  const purchase = { id: randomUUID(), actor: context.actor, workspace: context.workspace, expires: Date.now() + 15 * 60_000,
    item: data.item, itemId: item.id, revision: item.revision, quantity: data.quantity, unit: data.unit, cents: cents.toString(),
    day, baseQuantity: baseQuantity.toString(), store: data.store || undefined, source, shoppingId, summary };
  return { status: "preview", message: summary + " Save it?", preview_token: sign(purchase) };
}
