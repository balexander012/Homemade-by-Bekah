import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { after } from "next/server";
import { confirmMarketingConsent, durableConsent, requestMarketingConsent, runMarketingConsent } from "@/lib/bakery-marketing-consent";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { appOrigin, mailConfig, messageHtml, resend, ResendError, subscribeSegment } from "@/lib/bakery-mail";
import { bakeryFailure, bakeryRpc, boundedBody, publicHeaders, storefrontOrigin } from "@/lib/bakery-server";
import { IntegrationError } from "@/lib/integration";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const formToken = z.string().regex(/^[0-9a-f]{64}$/);
const htmlHeaders = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" };

export const maxDuration = 60;
function kickConsentQueue() {
  after(async () => {
    try { await runMarketingConsent(Date.now() + 35000); }
    catch { console.error("Bakery consent reconciliation will retry."); }
  });
}

function signupEnabled() {
  if (!bakeryFeatureEnabled("SUBSCRIPTIONS"))
    throw new IntegrationError("Order alerts are not accepting signups right now.", 503);
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: { ...publicHeaders(),
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
}

export async function GET(request: Request) {
  const parsed = formToken.safeParse(new URL(request.url).searchParams.get("token"));
  if (!parsed.success || !bakeryFeatureEnabled("SUBSCRIPTIONS"))
    return new Response(messageHtml("Link unavailable", "<p>Request a fresh link from the bakery website.</p>"), { headers: htmlHeaders, status: 400 });
  const body = `<form method="post" action="/api/bakery/subscribe"><input type="hidden" name="token" value="${parsed.data}"><button type="submit">Confirm my email subscription</button></form>`;
  return new Response(messageHtml("Confirm order alerts", body), { headers: htmlHeaders });
}

export async function POST(request: Request) {
  const headers = publicHeaders();
  try {
    signupEnabled();
    const origin = request.headers.get("origin");
    const contentType = request.headers.get("content-type") ?? "";
    const body = await boundedBody(request, 2048);
    if (contentType.startsWith("application/x-www-form-urlencoded")) {
      if (origin !== appOrigin()) throw new IntegrationError("Open the confirmation link on the bakery app.", 403);
      const token = formToken.parse(new URLSearchParams(body).get("token"));
      if (durableConsent() && await confirmMarketingConsent(token, origin)) {
        kickConsentQueue();
        return new Response(messageHtml("Email confirmed", "<p>Your choice was saved. You can unsubscribe from any order announcement.</p>"),
          { headers: htmlHeaders });
      }
      const email = await bakeryRpc<string | null>("bakery_subscription_confirm", { p_hash: hash(token) });
      if (!email) return new Response(messageHtml("Link already used or expired", "<p>Request a fresh link from the bakery website.</p>"), { headers: htmlHeaders, status: 400 });
      const segment = subscribeSegment();
      // Existing contacts stay globally unsubscribed if they opted out.
      const contact = `/contacts/${encodeURIComponent(email)}`;
      let existing = true;
      try { await resend(contact, "GET"); }
      catch (error) {
        if (!(error instanceof ResendError) || error.status !== 404) throw error;
        existing = false;
      }
      if (existing) await resend(`${contact}/segments/${segment}`, "POST");
      else await resend("/contacts", "POST", { email, segments: [{ id: segment }] });
      return new Response(messageHtml("Email confirmed", "<p>Order alerts follow the email preferences you set with Homemade by Bekah.</p>"), { headers: htmlHeaders });
    }
    if (!origin || origin !== storefrontOrigin() || !contentType.startsWith("application/json"))
      throw new IntegrationError("Sign up from the bakery website.", 403);
    const { email } = z.object({ email: z.email().max(254).transform((value) => value.trim().toLowerCase()), consent: z.literal(true) }).parse(JSON.parse(body));
    if (durableConsent()) {
      if (await requestMarketingConsent(email, origin)) kickConsentQueue();
      return Response.json({ message: "Check your inbox for a confirmation link. If you recently requested one, use the earlier email." }, { headers });
    }
    const { key, from, replyTo } = mailConfig();
    subscribeSegment();
    const token = randomBytes(32).toString("hex");
    const url = appOrigin() + "/api/bakery/subscribe?token=" + token;
    const emailKey = createHmac("sha256", key).update(email).digest("hex");
    const accepted = await bakeryRpc<boolean>("bakery_subscription_request", { p_email: email, p_email_key: emailKey, p_hash: hash(token) });
    if (accepted) await resend("/emails", "POST", { from, reply_to: replyTo, to: [email], subject: "Confirm bakery order alerts",
      html: messageHtml("Confirm your bakery emails", `<p><a href="${url}">Confirm order alerts</a></p><p>If you did not request this, you can ignore it.</p>`) },
      "bekah-signup-" + hash(token));
    return Response.json({ message: "Check your inbox for a confirmation link. If you recently requested one, use the earlier email." }, { headers });
  } catch (error) { return bakeryFailure(error, headers); }
}
