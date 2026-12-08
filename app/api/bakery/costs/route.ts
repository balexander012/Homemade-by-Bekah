import { z } from "zod";
import { authenticate, IntegrationError } from "@/lib/integration";
import { bakeryFailure, bakeryWorkspace, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { financePeriod } from "@/lib/bakery-finance";
import { purchaseInput } from "@/lib/notebook-costs";
import { getNotebookCosts, getNotebookMoney, logNotebookPurchase } from "@/lib/notebook-costs-server";

async function contextFor(request: Request) {
  const { client, userId, workspaces } = await authenticate(request,false);
  const workspace = bakeryWorkspace();
  if (workspace !== request.headers.get("x-bakery-workspace") || !workspaces.some(({ id }) => id === workspace))
    throw new IntegrationError("Open the bakery workspace to manage costs.",403);
  return { client, workspace, actor: userId };
}
export async function GET(request: Request) {
  try {
    const context = await contextFor(request);
    const params = new URL(request.url).searchParams;
    if (!params.has("from") && !params.has("through")) return Response.json(await getNotebookCosts(context), { headers: privateHeaders });
    const { from, through } = financePeriod.parse(Object.fromEntries(params));
    return Response.json(await getNotebookMoney(context,from,through), { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
export async function POST(request: Request) {
  try {
    const context = await contextFor(request);
    const data = purchaseInput.extend({ shoppingId: z.uuid().optional() }).parse(JSON.parse(await boundedBody(request,8192)));
    return Response.json(await logNotebookPurchase(context,data,data.shoppingId ? "shopping_list" : "app",data.shoppingId), { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
