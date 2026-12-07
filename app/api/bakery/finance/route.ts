import { bakeryFailure, bakeryRpc, boundedBody, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { financePeriod, manualMoney, type FinanceSummary } from "@/lib/bakery-finance";
import { IntegrationError } from "@/lib/integration";

async function authorize(request: Request) {
  if (process.env.BAKERY_ENABLE_FINANCE_REPORT !== "1") throw new IntegrationError("Financial reports are unavailable.", 503);
  const actor = await requireBakeryMember(request);
  const authorized = (process.env.BAKERY_FINANCE_OWNER_IDS ?? "").split(",").map((id) => id.trim());
  if (!authorized.includes(actor)) throw new IntegrationError("Owner access is required to open financial records.", 403);
  return actor;
}

export async function GET(request: Request) {
  try {
    await authorize(request);
    const input = financePeriod.parse(Object.fromEntries(new URL(request.url).searchParams));
    const data = await bakeryRpc<FinanceSummary>("bakery_finance_summary", { p_from: input.from, p_until: input.through });
    return Response.json(data, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await authorize(request);
    const { id, ...data } = manualMoney.parse(JSON.parse(await boundedBody(request, 4096)));
    const saved = await bakeryRpc<boolean>("bakery_record_money", { p_id: id, p_actor: actor, p_data: data });
    if (!saved) throw new IntegrationError("This financial entry reference is already used.", 409);
    return Response.json({ saved }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
