import { bakeryDeploymentEnv, bakeryFeatureEnabled } from "./deployment-config";
import { createHmac } from "node:crypto";
import { z } from "zod";
import { escapeMailHtml, mailConfig, messageHtml, resend, ResendError } from "./bakery-mail";
import { bakeryRpc, sameSecret } from "./bakery-server";
import { durableConsent } from "./bakery-marketing-consent";
import { pickupLabel } from "./bakery-orders";
import { IntegrationError } from "./integration";

const terms = {
  confirmation: "Your bakery order is confirmed",
  pickup_changed: "Your pickup time changed",
  pickup_reminder: "Your bakery pickup is coming up",
  ready: "Your bakery order is ready",
  canceled: "Your bakery pickup was canceled",
  refund: "A refund was recorded for your bakery order",
} as const;
type Kind = keyof typeof terms;
type Payload = { buyer: string; pickup: string; total: number; refund: number; items: { name: string; quantity: number }[] };
type Claim = { skipped: true } | { id: string; lease: string; order: string; kind: Kind; recipient: string; payload: Payload; templateVersion: number };
const usd = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

export function customerMessage(
  input: { kind: Kind; order: string; payload: Payload },
  business: { replyTo: string; instructions: string },
) {
  const { kind, order, payload } = input;
  const pickup = "<p>Pickup " + escapeMailHtml(pickupLabel(payload.pickup)) + "</p>";
  const items = "<ul>" + payload.items.map((item) =>
    "<li>" + item.quantity + " × " + escapeMailHtml(item.name) + "</li>").join("") + "</ul>";
  const event = {
    confirmation: pickup + items + "<p>Paid " + usd(payload.total) + "</p>",
    pickup_changed: "<p>Your updated pickup time is below.</p>" + pickup,
    pickup_reminder: pickup,
    ready: pickup,
    canceled: "<p>The scheduled pickup has been canceled. Contact the bakery if you have questions about the order.</p>",
    refund: "<p>Total refunded on this order " + usd(payload.refund) + ".</p>",
  }[kind];
  const instructions = ["confirmation", "pickup_changed", "pickup_reminder", "ready"].includes(kind)
    ? "<p>" + escapeMailHtml(business.instructions) + "</p>" : "";
  const html = messageHtml(terms[kind], "<p>Hi " + escapeMailHtml(payload.buyer) + ",</p>" + event + instructions +
    "<p>Order " + escapeMailHtml(order) + "</p><p>Questions? Reply to this email or contact " + escapeMailHtml(business.replyTo) + ".</p>");
  return { subject: terms[kind], html };
}

export async function runCustomerMail(deadline: number) {
  if (!bakeryFeatureEnabled("CUSTOMER_EMAIL")) return 0;
  const since = z.iso.datetime({ offset: true }).safeParse(process.env.BAKERY_CUSTOMER_EMAIL_NOT_BEFORE);
  const instructions = z.string().min(1).max(1000).safeParse(process.env.BAKERY_PICKUP_EMAIL_INSTRUCTIONS);
  const stage = bakeryDeploymentEnv() === "preview";
  const stageRecipient = z.email().safeParse(process.env.BAKERY_STAGING_CUSTOMER_EMAIL);
  if (!since.success || !instructions.success || (stage && !stageRecipient.success) ||
      !["production", "preview"].includes(bakeryDeploymentEnv() ?? ""))
    throw new IntegrationError("Customer notifications are not configured for this environment.", 503);
  const { from, replyTo } = mailConfig();
  let accepted = 0;
  for (let count = 0; count < 12 && Date.now() + 10_000 < deadline; count++) {
    const job = await bakeryRpc<Claim | null>("bakery_claim_customer_mail", {
      p_since: since.data, p_refunds: bakeryFeatureEnabled("CUSTOMER_REFUND_EMAIL"),
    });
    if (!job) break;
    if ("skipped" in job) continue;
    const finish = (state: string, provider: string | null, error: string | null) =>
      bakeryRpc<boolean>("bakery_finish_customer_mail", { p_id: job.id, p_lease: job.lease,
        p_state: state, p_provider: provider, p_error: error });
    if (job.templateVersion !== 1 || !z.email().safeParse(job.recipient).success ||
        stage && job.recipient !== stageRecipient.data?.toLowerCase()) {
      await finish("review", null, "recipient_or_template_unverified");
      continue;
    }
    const rendered = customerMessage(job, { replyTo, instructions: instructions.data });
    const body = await bakeryRpc<object | null>("bakery_prepare_customer_mail", {
      p_id: job.id, p_lease: job.lease,
      p_payload: { from, to: [job.recipient], reply_to: replyTo, ...rendered,
        subject: stage ? "Test · " + rendered.subject : rendered.subject },
    });
    if (!body) throw new IntegrationError("Notification claim expired before sending.", 503);
    let result;
    try {
      result = z.object({ id: z.uuid() }).parse(await resend("/emails", "POST", body, "bakery-order-mail/" + job.id));
    } catch (error) {
      const code = error instanceof ResendError ? error.status : 0;
      const retry = code === 0 || code === 409 || code === 429 || code >= 500;
      await finish(retry ? "retry" : "review", null, code ? "provider_" + code : "provider_response_uncertain");
      continue;
    }
    if (await finish("accepted", result.id, null)) accepted++;
  }
  return accepted;
}

const eventId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export function verifyResendWebhook(raw: string, headers: Headers, secret: string, now = Date.now()) {
  const id = eventId.safeParse(headers.get("svix-id"));
  const timestamp = headers.get("svix-timestamp") ?? "";
  const signatures = headers.get("svix-signature") ?? "";
  if (!id.success || !/^\d{1,13}$/.test(timestamp) || Math.abs(now - 1000 * Number(timestamp)) > 300_000 ||
      signatures.length > 2048 || !/^whsec_[A-Za-z0-9+/_-]{16,}={0,2}$/.test(secret)) return null;
  const key = Buffer.from(secret.slice(6), "base64");
  const expected = createHmac("sha256", key).update(id.data + "." + timestamp + "." + raw).digest("base64");
  return signatures.split(/\s+/).some((signature) => signature.startsWith("v1,") && sameSecret(signature.slice(3), expected)) ? id.data : null;
}

export async function recordCustomerMailReceipt(raw: string, headers: Headers) {
  const secret = process.env.BAKERY_RESEND_WEBHOOK_KEY;
  if (!secret) throw new IntegrationError("Email webhook is disabled.", 503);
  const id = verifyResendWebhook(raw, headers, secret);
  if (!id) throw new IntegrationError("Invalid email provider signature.", 401);
  const event = z.object({ type: z.string(), created_at: z.iso.datetime({ offset: true }), data: z.unknown() }).parse(JSON.parse(raw));
  if (durableConsent() && ["contact.updated", "contact.deleted"].includes(event.type)) {
    const contact = z.object({ email: z.email(), unsubscribed: z.boolean().optional() }).parse(event.data);
    if (contact.unsubscribed || event.type === "contact.deleted") {
      return bakeryRpc<boolean>("bakery_record_marketing_opt_out", {
        p_email: contact.email.toLowerCase(), p_event: id, p_at: event.created_at,
      });
    }
  }
  const kinds: Record<string, string> = {
    "email.delivered": "delivered", "email.bounced": "suppressed",
    "email.complained": "suppressed", "email.suppressed": "suppressed", "email.failed": "review",
  };
  const state = kinds[event.type];
  if (!state) return "ignored";
  const data = z.object({ email_id: z.uuid() }).parse(event.data);
  return bakeryRpc<boolean>("bakery_record_resend_receipt", {
    p_event: id, p_provider: data.email_id, p_state: state, p_at: event.created_at,
  });
}
