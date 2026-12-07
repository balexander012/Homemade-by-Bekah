import { runOwnerAlerts } from "@/lib/bakery-owner-alerts";
import { runMarketingConsent } from "@/lib/bakery-marketing-consent";
import { runCustomerMail } from "@/lib/bakery-customer-mail";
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
    const [square, mail, customerMail, marketing, owners] = await Promise.allSettled([
      process.env.BAKERY_SQUARE_ACCESS_TOKEN ? reconcileSquare({ deadline }) : Promise.resolve(null),
      runMailJobs(deadline),
      runCustomerMail(deadline),
      runMarketingConsent(deadline),
      runOwnerAlerts(deadline),
    ]);
    return Response.json({
      reconciliation: square.status === "fulfilled" ? square.value : "failed",
      notifications: mail.status === "fulfilled" && customerMail.status === "fulfilled" && marketing.status === "fulfilled" && owners.status === "fulfilled" ? "checked" : "failed",
    }, { headers: privateHeaders, status: square.status === "rejected" || mail.status === "rejected" || customerMail.status === "rejected" || marketing.status === "rejected" || owners.status === "rejected" ? 503 : 200 });
  } catch (error) { return bakeryFailure(error); }
}
