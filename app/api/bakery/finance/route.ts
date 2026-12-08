import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { bakeryFailure, bakeryRpc, boundedBody, canViewBakeryFinance, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { costAction, financePeriod, manualMoney, type FinanceActivity, type FinanceSummary, type InventoryCosts, type MaterialCosts } from "@/lib/bakery-finance";
import { IntegrationError } from "@/lib/integration";

async function authorize(request: Request) {
  if (!bakeryFeatureEnabled("FINANCE_REPORT")) throw new IntegrationError("Financial reports are unavailable.", 503);
  const actor = await requireBakeryMember(request);
  if (!canViewBakeryFinance(actor)) throw new IntegrationError("Owner access is required to open financial records.", 403);
  return actor;
}

export async function GET(request: Request) {
  try {
    await authorize(request);
    const input = financePeriod.parse(Object.fromEntries(new URL(request.url).searchParams));
    const period = { p_from: input.from, p_until: input.through };
    const costing = bakeryFeatureEnabled("INVENTORY_COSTING");
    const [data, costs, payouts, materials, activity] = await Promise.all([
      bakeryRpc<FinanceSummary>("bakery_finance_summary", period),
      costing ? bakeryRpc<InventoryCosts>("bakery_finance_cost_summary", period) : null,
      bakeryFeatureEnabled("PAYOUTS")
        ? bakeryRpc<FinanceSummary["payouts"]>("bakery_finance_payouts", period) : null,
      costing ? bakeryRpc<MaterialCosts>("bakery_finance_materials", period) : null,
      bakeryFeatureEnabled("FINANCE_ACTIVITY")
        ? bakeryRpc<FinanceActivity>("bakery_finance_activity", period).catch(() => null) : null,
    ]);
    return Response.json({ ...data, costs, payouts, materials, activity }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await authorize(request);
    const raw = JSON.parse(await boundedBody(request, 4096));
    const cost = costAction.safeParse(raw);
    if (cost.success) {
      if (!bakeryFeatureEnabled("INVENTORY_COSTING")) throw new IntegrationError("Inventory costing is unavailable.", 503);
      if (cost.data.action === "approve_costing") await bakeryRpc("bakery_approve_cost_policy", { p_actor: actor });
      else {
        const { id, item, revision, cents, note } = cost.data;
        if (!await bakeryRpc("bakery_open_inventory_cost", {
          p_actor: actor, p_id: id, p_item: item, p_revision: revision, p_value: cents, p_note: note,
        })) throw new IntegrationError("This opening value reference is already used.", 409);
      }
      return Response.json({ saved: true }, { headers: privateHeaders });
    }
    const { id, ...data } = manualMoney.parse(raw);
    const saved = await bakeryRpc<boolean>("bakery_record_money", { p_id: id, p_actor: actor, p_data: data });
    if (!saved) throw new IntegrationError("This financial entry reference is already used.", 409);
    return Response.json({ saved }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
