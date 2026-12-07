import { authorizeServer, bakeryFailure, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { backfillSquarePickups, reconcileSquare, squareBackfill } from "@/lib/bakery-square";
import { runMailJobs } from "@/lib/bakery-mail";

export const maxDuration = 60;
export async function POST(request: Request) {
  try {
    authorizeServer(request, process.env.BAKERY_WORKER_TOKEN);
    if (request.body && request.headers.get("content-type")?.startsWith("application/json")) {
      const data = squareBackfill.parse(JSON.parse(await boundedBody(request, 8192)));
      return Response.json(await backfillSquarePickups(data), { headers: privateHeaders });
    }
    const deadline = Date.now() + 35000;
    const [square, mail] = await Promise.allSettled([
      process.env.BAKERY_SQUARE_ACCESS_TOKEN ? reconcileSquare({ deadline }) : Promise.resolve(null),
      runMailJobs(deadline),
    ]);
    return Response.json({
      reconciliation: square.status === "fulfilled" ? square.value : "failed",
      notifications: mail.status === "fulfilled" ? "checked" : "failed",
    }, { headers: privateHeaders, status: square.status === "rejected" || mail.status === "rejected" ? 503 : 200 });
  } catch (error) { return bakeryFailure(error); }
}
