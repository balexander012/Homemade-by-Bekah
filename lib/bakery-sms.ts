import { bakeryDeploymentEnv, bakeryFeatureEnabled } from "./deployment-config";
import { createHmac } from "node:crypto";
import { z } from "zod";
import { bakeryRpc, liveAvailability, sameSecret } from "./bakery-server";
import { pickupLabel } from "./bakery-orders";
import { IntegrationError } from "./integration";

export const smsDisclosure = "Homemade by Bekah order alerts. Frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. Signing up is optional.";
export const usPhone = z.string().regex(/^\+1[2-9][0-9]{9}$/);
const accountSid = z.string().regex(/^AC[0-9a-f]{32}$/i);
const messagingServiceSid = z.string().regex(/^MG[0-9a-f]{32}$/i);
const messageSid = z.string().regex(/^(SM|MM)[0-9a-f]{32}$/i);
const callback = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash;
});
const quietHour = z.coerce.number().int().min(0).max(23);
export const smsSignupEnabled = () => bakeryFeatureEnabled("SMS_SIGNUP");
export const smsSendEnabled = () => bakeryFeatureEnabled("SMS_MARKETING") &&
  process.env.BAKERY_SMS_SENDER_VERIFIED === "1" && bakeryDeploymentEnv() === "production";

function webhookConfig() {
  const account = accountSid.safeParse(process.env.BAKERY_TWILIO_ACCOUNT);
  const secret = process.env.BAKERY_TWILIO_AUTH_TOKEN;
  const origin = callback.safeParse(process.env.BAKERY_SMS_WEBHOOK_URL);
  if (!account.success || !secret || !origin.success) throw new IntegrationError("SMS verification is unavailable.", 503);
  return { account: account.data, secret, webhook: origin.data };
}

export function twilioFormSignature(url: string, form: URLSearchParams, signature: string, key: string) {
  const keys = [...new Set(form.keys())].sort();
  const payload = url + keys.map((name) => [...new Set(form.getAll(name))].sort().map((value) => name + value).join("")).join("");
  return sameSecret(signature, createHmac("sha1", key).update(payload).digest("base64"));
}

export async function handleTwilioForm(raw: string, signature: string, query: URLSearchParams) {
  const { account, secret, webhook } = webhookConfig();
  const job = z.uuid().safeParse(query.get("job"));
  const expected = job.success ? webhook + "?job=" + job.data : webhook;
  if (query.size !== (job.success ? 1 : 0)) throw new IntegrationError("Invalid SMS callback.", 400);
  const form = new URLSearchParams(raw);
  if (new Set(form.keys()).size !== [...form.keys()].length ||
      !twilioFormSignature(expected, form, signature, secret) || form.get("AccountSid") !== account)
    throw new IntegrationError("Invalid SMS provider signature.", 401);
  const sid = messageSid.parse(form.get("MessageSid"));
  if (job.success) {
    const states: Record<string, string> = { sent: "accepted", delivered: "delivered", failed: "failed", undelivered: "failed" };
    const state = states[form.get("MessageStatus") ?? ""];
    if (!state) return "ignored";
    return bakeryRpc<boolean>("bakery_record_sms_receipt", { p_job: job.data, p_sid: sid, p_state: state });
  }
  const kind = z.enum(["STOP", "START", "HELP"]).safeParse(form.get("OptOutType"));
  if (!kind.success) return "ignored";
  const from = usPhone.parse(form.get("From"));
  return bakeryRpc<boolean>("bakery_apply_sms_keyword", { p_phone: from, p_event: sid, p_message: kind.data });
}

export function requestSmsConsent(phone: string, origin: string) {
  return bakeryRpc<boolean>("bakery_request_sms_consent", { p_phone: phone, p_origin: origin, p_disclosure: smsDisclosure });
}

export function smsQuietHours(now: Date, first: number, last: number): boolean {
  const localHour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hour: "numeric", hourCycle: "h23",
  }).format(now));
  return localHour < first || localHour >= last;
}

export async function runWindowSms(deadline: number) {
  if (!smsSendEnabled()) return;
  const { account, secret, webhook } = webhookConfig();
  const service = messagingServiceSid.parse(process.env.BAKERY_TWILIO_SERVICE);
  const min = quietHour.parse(process.env.BAKERY_SMS_FIRST_HOUR);
  const max = quietHour.parse(process.env.BAKERY_SMS_LAST_HOUR);
  const menu = callback.parse(process.env.BAKERY_MENU_URL);
  if (min >= max) throw new IntegrationError("Check the SMS quiet hours.", 503);
  type Job = { id: string; lease: string; phone: string; kind: "open" | "closing"; window: string };
  for (let count = 0; count < 50 && Date.now() + 10_000 < deadline && !smsQuietHours(new Date(), min, max); count++) {
    const job = await bakeryRpc<Job | null>("bakery_claim_window_sms");
    if (!job) break;
    const finish = (state: string, sid: string | null = null) => bakeryRpc<boolean>("bakery_finish_window_sms", {
      p_id: job.id, p_lease: job.lease, p_state: state, p_sid: sid,
    });
    const prepare = (retry: boolean) => bakeryRpc<boolean>("bakery_prepare_window_sms", {
      p_id: job.id, p_lease: job.lease, p_retry: retry,
    });
    let window;
    try { window = await liveAvailability(); }
    catch (error) {
      await prepare(true);
      throw error;
    }
    if (!window.open || window.id !== job.window || !window.closesAt || !window.slots.length || !window.variants.some((item) => item.available)) {
      await finish("canceled"); continue;
    }
    const message = "Homemade by Bekah: " + (job.kind === "open" ? "Orders are open." : "Order cutoff is approaching.") +
      " Order by " + pickupLabel(window.closesAt) + ". " + menu + " Reply STOP to opt out.";
    if (message.length > 300) { await finish("review"); continue; }
    if (smsQuietHours(new Date(), min, max)) { await prepare(true); break; }
    if (!await prepare(false)) continue;
    let response: Response;
    try {
      response = await fetch("https://api.twilio.com/2010-04-01/Accounts/" + account + "/Messages.json", {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
        headers: { Authorization: "Basic " + Buffer.from(account + ":" + secret).toString("base64") },
        body: new URLSearchParams({ To: job.phone, MessagingServiceSid: service, Body: message, StatusCallback: webhook + "?job=" + job.id }),
      });
    } catch {
      // A carrier callback can settle an ambiguous submission. Avoid a second send.
      await finish("review");
      continue;
    }
    if (response.status === 429) { await prepare(true); break; }
    if (!response.ok) {
      await finish([400, 401, 403, 404].includes(response.status) ? "failed" : "review");
      continue;
    }
    const result = z.object({ sid: messageSid }).safeParse(await response.json().catch(() => null));
    if (result.success) await finish("accepted", result.data.sid);
    else await finish("review");
  }
}
