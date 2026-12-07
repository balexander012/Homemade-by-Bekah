import { authorizeServer, bakeryFailure, privateHeaders } from "@/lib/bakery-server";
import { reconcilePayments } from "@/lib/bakery-square";
import { runMailJobs } from "@/lib/bakery-mail";

export const maxDuration = 60;
export async function POST(request: Request) {
  try {
    authorizeServer(request, process.env.BAKERY_WORKER_TOKEN);
    const deadline = Date.now() + 35000;
    const [square, mail] = await Promise.allSettled([
      process.env.BAKERY_SQUARE_ACCESS_TOKEN ? reconcilePayments({ deadline }) : Promise.resolve(null),
      runMailJobs(deadline),
    ]);
    return Response.json({
      reconciliation: square.status === "fulfilled" ? square.value : "failed",
      notifications: mail.status === "fulfilled" ? "checked" : "failed",
    }, { headers: privateHeaders, status: square.status === "rejected" || mail.status === "rejected" ? 503 : 200 });
  } catch (error) { return bakeryFailure(error); }
}
