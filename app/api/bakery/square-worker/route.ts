import { authorizeServer, bakeryFailure, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { backfillSquarePickups, reconcileSquare, squareBackfill } from "@/lib/bakery-square";
import { squareWorkEnabled } from "@/lib/bakery-square-work";
import { IntegrationError } from "@/lib/integration";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    authorizeServer(request, process.env.BAKERY_SQUARE_RECONCILE_TOKEN);
    if (!squareWorkEnabled()) throw new IntegrationError("The Square reconciliation queue is disabled.", 503);
    if (request.body) {
      const input = squareBackfill.parse(JSON.parse(await boundedBody(request, 8192)));
      return Response.json(await backfillSquarePickups(input), { headers: privateHeaders });
    }
    const reconciliation = await reconcileSquare({ deadline: Date.now() + 35_000 });
    return Response.json({ reconciliation }, { headers: privateHeaders });
  } catch (error) {
    return bakeryFailure(error);
  }
}
