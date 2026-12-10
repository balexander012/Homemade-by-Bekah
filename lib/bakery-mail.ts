import { bakeryFeatureEnabled } from "./deployment-config";
import { z } from "zod";
import { pickupLabel } from "./bakery-orders";
import { bakeryRpc, liveAvailability } from "./bakery-server";
import { IntegrationError } from "./integration";
import { sendBakeryPush } from "./bakery-push";

export class ResendError extends Error {
  constructor(public status: number) { super("The email provider did not accept the request."); }
}

export function mailConfig() {
  const key = process.env.BAKERY_RESEND_API_KEY;
  const from = process.env.BAKERY_MAIL_FROM;
  const replyTo = process.env.BAKERY_REPLY_TO;
  if (!key || !from || !replyTo) throw new IntegrationError("Bakery email is not configured.", 503);
  return { key, from, replyTo };
}

export function appOrigin() {
  const raw = process.env.BAKERY_APP_ORIGIN;
  const url = raw ? new URL(raw) : null;
  if (!url || url.protocol !== "https:" || url.href !== url.origin + "/")
    throw new IntegrationError("Set the bakery app HTTPS origin.", 503);
  return url.origin;
}

export async function resend(path: string, method: "POST" | "GET", body?: unknown, idempotencyKey?: string) {
  const { key } = mailConfig();
  const response = await fetch("https://api.resend.com" + path, { method, redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(8000), headers: { Authorization: "Bearer " + key, "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) throw new ResendError(response.status);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export function escapeMailHtml(text: string) {
  return text.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export function messageHtml(heading: string, body: string) {
  return `<main style="background:#FAF6EC;color:#2B2721;padding:28px;font:16px/1.5 Georgia,serif"><p style="color:#4A5530">Homemade by Bekah</p><h1 style="color:#4A5530">${escapeMailHtml(heading)}</h1>${body}</main>`;
}

export function subscribeSegment() {
  const result = z.uuid().safeParse(process.env.BAKERY_RESEND_SEGMENT_ID);
  if (!result.success) throw new IntegrationError("Order alerts are not accepting signups right now.", 503);
  return result.data;
}

type Job = { id: string; kind: "orders_open" | "orders_closing" | "paid_order"; reference: string; status: string; provider_id: string | null; created_at: string; send_after?: string | null; window_revision?: number | null };
type JobState = "pending" | "sending" | "sent" | "failed" | "review" | "skipped";
const step = (job: Job, expected: string, next: JobState, provider?: string) =>
  bakeryRpc<boolean>("bakery_job_step", { p_id: job.id, p_expected: expected, p_next: next, p_provider: provider ?? null });

async function broadcast(job: Job) {
  if (!bakeryFeatureEnabled("BROADCASTS") ||
      job.send_after && !bakeryFeatureEnabled("SCHEDULED_EMAILS")) return;
  const closing = job.kind === "orders_closing";
  const heading = closing ? "Orders close soon" : "Orders are open";
  const { from, replyTo } = mailConfig();
  const segment = subscribeSegment();
  let provider = job.provider_id;
  if (job.status === "sending") {
    if (!provider) { await step(job, "sending", "failed"); return; }
    const existing = z.object({ status: z.string() }).parse(await resend("/broadcasts/" + encodeURIComponent(provider), "GET"));
    await step(job, "sending", ["queued", "sent"].includes(existing.status) ? "sent" : "review");
    return;
  }
  if (!await step(job, job.status, "sending")) return;
  let sendAttempted = false;
  try {
    const window = await liveAvailability();
    if (!window.open || window.id !== job.reference || !window.closesAt || !window.slots.length ||
      (job.window_revision != null && window.revision !== job.window_revision) ||
      !window.variants.some((item) => item.available)) { await step(job, "sending", "skipped"); return; }
    const menu = new URL(process.env.BAKERY_MENU_URL ?? "");
    if (menu.protocol !== "https:") throw new Error("Set the approved menu URL.");
    const cutoff = pickupLabel(window.closesAt);
    const slots = window.slots.map(pickupLabel).join(" · ");
    // Creating a draft may be repeated if its response is lost. An orphaned
    // draft sends nothing. Store a single provider ID before attempting send.
    if (!provider) {
      provider = z.object({ id: z.uuid() }).parse(await resend("/broadcasts", "POST", {
        name: "Bakery window " + job.kind + " " + job.reference, segment_id: segment, from, reply_to: replyTo,
        subject: heading + " at Homemade by Bekah", send: false,
        html: messageHtml(heading, `<p>Order by ${escapeMailHtml(cutoff)}.</p><p>Pickup times available when we sent this note: ${escapeMailHtml(slots)}.</p><p><a href="${escapeMailHtml(menu.href)}">See the current menu and order</a></p><p><a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>`),
      })).id;
      if (!await step(job, "sending", "sending", provider)) return;
    }
    const current = await liveAvailability();
    if (!current.open || current.id !== job.reference || !current.slots.length || !current.variants.some((item) => item.available)) {
      await step(job, "sending", "skipped"); return;
    }
    if (current.revision !== window.revision) { await step(job, "sending", "review"); return; }
    sendAttempted = true;
    await resend("/broadcasts/" + encodeURIComponent(provider) + "/send", "POST", {});
    await step(job, "sending", "sent");
  } catch (error) {
    if (sendAttempted && !(error instanceof ResendError && [400, 401, 403, 404, 422, 429].includes(error.status))) {
      // Leave the claimed draft for provider-status recovery. Never blindly
      // resend a broadcast after an ambiguous write or a server restart.
      return;
    }
    await step(job, "sending", "failed");
  }
}

async function paidAlert(job: Job) {
  if (!bakeryFeatureEnabled("PAID_ALERTS") || bakeryFeatureEnabled("MULTI_OWNER_ALERTS")) return;
  const recipient = process.env.BAKERY_ORDER_ALERT_EMAIL;
  const actor = z.uuid().safeParse(process.env.BAKERY_ORDER_ALERT_USER_ID);
  const url = appOrigin() + "/?order=" + job.reference;
  // A stale in-flight push might have arrived. Avoid a duplicate fallback.
  if (job.status === "sending") { await step(job, "sending", "review"); return; }
  if (!await step(job, job.status, "sending")) return;
  let pushAttempted = false;
  try {
    const target = await bakeryRpc<{ pending: boolean; subscription: unknown }>("bakery_alert_target", {
      p_reference: job.reference, p_actor: actor.success ? actor.data : null,
    });
    if (!target.pending || Date.now() - Date.parse(job.created_at) >= 23 * 3600000) { await step(job, "sending", "skipped"); return; }
    if (job.provider_id !== "email" && target.subscription && process.env.BAKERY_VAPID_PRIVATE_KEY) {
      pushAttempted = true;
      const sent = await sendBakeryPush(target.subscription, job.reference);
      if (sent) { await step(job, "sending", "sent", "push"); return; }
      pushAttempted = false;
    }
    if (!recipient) {
      await step(job, "sending", "review"); return;
    }
    const { from, replyTo } = mailConfig();
    if (!await step(job, "sending", "sending", "email")) return;
    await resend("/emails", "POST", { from, reply_to: replyTo, to: [recipient],
      subject: "A paid bakery order is ready to review",
      html: messageHtml("New paid order", `<p><a href="${escapeMailHtml(url)}">Open your private pickup schedule</a></p>`) }, "bekah-order-" + job.reference);
    await step(job, "sending", "sent", "email");
  } catch {
    await step(job, "sending", pushAttempted ? "review" : "failed");
  }
}

export async function runMailJobs(deadline = Date.now() + 35000) {
  const jobs = await bakeryRpc<Job[]>("bakery_pending_jobs", {
    p_paid: bakeryFeatureEnabled("PAID_ALERTS"),
    p_broadcast: bakeryFeatureEnabled("BROADCASTS"),
  });
  let failed = false;
  for (const job of jobs) {
    if (Date.now() > deadline) break;
    try {
      if (job.kind === "orders_open" || job.kind === "orders_closing") await broadcast(job);
      else await paidAlert(job);
    } catch { failed = true; }
  }
  await bakeryRpc("bakery_subscription_cleanup");
  if (failed) throw new IntegrationError("One or more notifications could not be checked.", 503);
}
