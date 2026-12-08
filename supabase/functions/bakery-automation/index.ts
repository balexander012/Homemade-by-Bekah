import { runCustomerMail, recordCustomerMailReceipt } from "../../../lib/bakery-customer-mail";
import { runMailJobs } from "../../../lib/bakery-mail";
import { runMarketingConsent } from "../../../lib/bakery-marketing-consent";
import { runOwnerAlerts } from "../../../lib/bakery-owner-alerts";
import { authorizeServer, bakeryFailure, boundedBody, privateHeaders } from "../../../lib/bakery-server";
import { runWindowSms } from "../../../lib/bakery-sms";
import { drainSquareWork, processSquareEvent, reconcileSquare } from "../../../lib/bakery-square";
import { squareWorkEnabled } from "../../../lib/bakery-square-work";
import { automationSupabaseAllowed } from "../../../lib/deployment-config";
import { IntegrationError } from "../../../lib/integration";

type WaitUntil = (work: Promise<unknown>) => void;

export async function handleBakeryAutomation(request: Request, waitUntil?: WaitUntil): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Use POST." }, { status: 405, headers: { ...privateHeaders, Allow: "POST" } });
  }

  try {
    const action = new URL(request.url).pathname.match(/\/bakery-automation\/(square-webhook|reconcile|notifications|resend-events)$/)?.[1];
    if (!action) throw new IntegrationError("Bakery automation route not found.", 404);
    if (!automationSupabaseAllowed(process.env)) throw new IntegrationError("Bakery automation project is not configured.", 503);
    if (action === "resend-events") {
      const result = await recordCustomerMailReceipt(await boundedBody(request, 262144), request.headers);
      return Response.json({ result }, { headers: privateHeaders });
    }
    if (action === "square-webhook") {
      if (!squareWorkEnabled()) throw new IntegrationError("The Square reconciliation queue is disabled.", 503);
      const raw = await boundedBody(request, 262144);
      const result = await processSquareEvent(raw, request.headers.get("x-square-hmacsha256-signature") ?? "");
      if (result === "queued" && waitUntil) {
        waitUntil(drainSquareWork().catch(() => console.error("Square work is queued for reconciliation.")));
      }
      return Response.json({ result }, { headers: privateHeaders });
    }

    const deadline = Date.now() + 35_000;
    if (action === "reconcile") {
      authorizeServer(request, process.env.BAKERY_AUTOMATION_TOKEN);
      if (!squareWorkEnabled()) throw new IntegrationError("The Square reconciliation queue is disabled.", 503);
      const reconciliation = await reconcileSquare({ deadline });
      return Response.json({ reconciliation }, { headers: privateHeaders });
    }

    authorizeServer(request, process.env.BAKERY_AUTOMATION_NOTIFICATION_TOKEN);
    if (process.env.BAKERY_AUTOMATION_NOTIFICATIONS !== "1") {
      throw new IntegrationError("Scheduled bakery notifications are disabled.", 503);
    }
    const jobs = await Promise.allSettled([
      runMailJobs(deadline), runCustomerMail(deadline), runMarketingConsent(deadline),
      runOwnerAlerts(deadline), runWindowSms(deadline),
    ]);
    const failed = jobs.some((job) => job.status === "rejected");
    return Response.json({ notifications: failed ? "failed" : "checked" }, {
      status: failed ? 503 : 200, headers: privateHeaders,
    });
  } catch (error) {
    return bakeryFailure(error);
  }
}

export default {
  fetch(request: Request) {
    const edge = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil: WaitUntil } }).EdgeRuntime;
    return handleBakeryAutomation(request, edge ? (work) => edge.waitUntil(work) : undefined);
  },
};
