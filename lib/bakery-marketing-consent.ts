import { bakeryDeploymentEnv, bakeryFeatureEnabled } from "./deployment-config";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { appOrigin, mailConfig, messageHtml, resend, ResendError, subscribeSegment } from "./bakery-mail";
import { bakeryRpc, bakeryWorkspace, sameSecret } from "./bakery-server";
import { IntegrationError } from "./integration";

type ConsentJob = { id: string; lease: string; email: string; nonce: string; kind: "verify" | "enroll"; tokenHash: string | null };

export const durableConsent = () => bakeryFeatureEnabled("DURABLE_CONSENT");
export const consentTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

function consentToken(nonce: string) {
  const key = process.env.BAKERY_CONSENT_SIGNING_KEY;
  if (!key || key.length < 32) throw new IntegrationError("Bakery confirmation links are unavailable.", 503);
  return createHmac("sha256", key).update("bakery/email-order-alerts-v1/" + bakeryWorkspace() + "/" + nonce).digest("hex");
}

export async function requestMarketingConsent(email: string, origin: string) {
  const nonce = randomUUID();
  return bakeryRpc<boolean>("bakery_request_marketing_consent", {
    p_email: email, p_origin: origin, p_nonce: nonce, p_hash: consentTokenHash(consentToken(nonce)),
  });
}

export function confirmMarketingConsent(token: string, origin: string) {
  return bakeryRpc<boolean>("bakery_confirm_marketing_consent", { p_hash: consentTokenHash(token), p_origin: origin });
}

async function enroll(job: ConsentJob, segment: string) {
  const contact = "/contacts/" + encodeURIComponent(job.email);
  let existing: { unsubscribed: boolean } | null;
  try {
    existing = z.object({ unsubscribed: z.boolean() }).parse(await resend(contact, "GET"));
  } catch (error) {
    if (!(error instanceof ResendError) || error.status !== 404) throw error;
    existing = null;
  }
  if (existing?.unsubscribed) {
    await bakeryRpc("bakery_record_marketing_opt_out", {
      p_email: job.email, p_event: "provider-lookup-" + job.id, p_at: new Date().toISOString(),
    });
    return;
  }
  if (existing) await resend(contact + "/segments/" + segment, "POST");
  else await resend("/contacts", "POST", { email: job.email, segments: [{ id: segment }] });
}

export async function runMarketingConsent(deadline: number) {
  if (!durableConsent() || !bakeryFeatureEnabled("SUBSCRIPTIONS")) return;
  const preview = bakeryDeploymentEnv() === "preview";
  const permissiveHost = bakeryDeploymentEnv() === "production" || preview;
  const recipient = z.email().safeParse(process.env.BAKERY_STAGING_CUSTOMER_EMAIL);
  if (!permissiveHost || preview && !recipient.success) throw new IntegrationError("Confirm the email environment before sending.", 503);
  const { from, replyTo } = mailConfig();
  const origin = appOrigin();
  const segment = subscribeSegment();
  for (let count = 0; count < 12 && Date.now() + 17_000 < deadline; count++) {
    const job = await bakeryRpc<ConsentJob | null>("bakery_claim_marketing_consent");
    if (!job) break;
    let outcome = "done";
    try {
      if (preview && job.email !== recipient.data?.toLowerCase()) {
        outcome = "review";
      } else if (job.kind === "verify") {
        const token = consentToken(job.nonce);
        if (!job.tokenHash || !sameSecret(consentTokenHash(token), job.tokenHash)) outcome = "review";
        else await resend("/emails", "POST", {
          from, reply_to: replyTo, to: [job.email], subject: "Confirm bakery order alerts",
          html: messageHtml("Confirm your bakery emails",
            `<p><a href="${origin}/api/bakery/subscribe?token=${token}">Confirm order alerts</a></p><p>If you did not request this, you can ignore it.</p>`),
        }, "bakery-consent/" + job.nonce);
      } else {
        await enroll(job, segment);
      }
    } catch (error) {
      const status = error instanceof ResendError ? error.status : 0;
      outcome = status === 0 || status === 409 || status === 429 || status >= 500 ? "retry" : "review";
    }
    await bakeryRpc("bakery_finish_marketing_consent", { p_id: job.id, p_lease: job.lease, p_outcome: outcome });
  }
}
