import { bakeryDeploymentEnv, bakeryFeatureEnabled } from "./deployment-config";
import { createHash } from "node:crypto";
import { z } from "zod";
import { appOrigin, mailConfig, messageHtml, resend } from "./bakery-mail";
import { pushSubscription, sendBakeryPush } from "./bakery-push";
import { bakeryRpc } from "./bakery-server";
import { IntegrationError } from "./integration";

export const ownerAlertEvents = ["paid", "pickup_changed", "canceled"] as const;
export type OwnerAlertEvent = typeof ownerAlertEvents[number];
const descriptions: Record<OwnerAlertEvent, string> = {
  paid: "A paid bakery order is ready to review.",
  pickup_changed: "A bakery pickup time changed.",
  canceled: "A bakery pickup was canceled.",
};
type AlertJob = { id: string; order: string; actor: string; kind: OwnerAlertEvent; lease: string; devices: unknown[] };

export const multiOwnerAlerts = () => bakeryFeatureEnabled("MULTI_OWNER_ALERTS");
export function alertOwners() {
  if (!multiOwnerAlerts()) {
    const prior = z.uuid().safeParse(process.env.BAKERY_ORDER_ALERT_USER_ID);
    return prior.success ? [prior.data] : [];
  }
  return [...new Set((process.env.BAKERY_ORDER_ALERT_USER_IDS ?? "").split(",").map((id) => id.trim()))]
    .filter((id) => z.uuid().safeParse(id).success);
}

async function sendToDevice(job: AlertJob, input: unknown) {
  const parsed = pushSubscription.safeParse(input);
  if (!parsed.success) return null;
  const hash = createHash("sha256").update(parsed.data.endpoint).digest("hex");
  try {
    return { hash, status: await sendBakeryPush(parsed.data, job.order, job.kind) ? "accepted" : "unavailable" };
  } catch {
    return { hash, status: "uncertain" };
  }
}

export async function runOwnerAlerts(deadline: number) {
  if (!multiOwnerAlerts() || bakeryDeploymentEnv() !== "production") return;
  const allowed = alertOwners();
  const since = z.iso.datetime({ offset: true }).safeParse(process.env.BAKERY_OWNER_ALERTS_NOT_BEFORE);
  if (!allowed.length || !since.success) throw new IntegrationError("Owner alerts are not configured.", 503);
  const fallback = z.record(z.uuid(), z.email()).parse(JSON.parse(process.env.BAKERY_ORDER_ALERT_FALLBACKS ?? "{}"));
  for (let count = 0; count < 10 && Date.now() + 17_000 < deadline; count++) {
    const job = await bakeryRpc<AlertJob | null>("bakery_claim_owner_alert", { p_allowed: allowed, p_since: since.data });
    if (!job) break;
    const devices = (await Promise.all(job.devices.map((device) => sendToDevice(job, device)))).filter((item) => item !== null);
    let provider: string | null = null;
    let status = "skipped";
    if (devices.some((item) => item.status === "accepted")) status = "push_accepted";
    else if (devices.some((item) => item.status === "uncertain")) status = "review";
    else if (fallback[job.actor]) {
      try {
        const { from, replyTo } = mailConfig();
        const link = appOrigin() + "/?order=" + job.order;
        const email = await resend("/emails", "POST", { from, reply_to: replyTo, to: [fallback[job.actor]],
          subject: descriptions[job.kind], html: messageHtml("Bakery order update",
            `<p>${descriptions[job.kind]}</p><p><a href="${link}">Open your private workspace</a></p>`),
        }, "bakery-owner-alert/" + job.id);
        provider = z.object({ id: z.uuid() }).parse(email).id;
        status = "email_accepted";
      } catch { status = "review"; }
    }
    await bakeryRpc("bakery_finish_owner_alert", {
      p_id: job.id, p_lease: job.lease, p_status: status, p_provider: provider, p_devices: devices,
    });
  }
}
