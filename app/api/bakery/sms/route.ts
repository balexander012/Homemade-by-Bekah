import { z } from "zod";
import { bakeryFailure, boundedBody, publicHeaders, storefrontOrigin } from "@/lib/bakery-server";
import { handleTwilioForm, requestSmsConsent, smsSignupEnabled, usPhone } from "@/lib/bakery-sms";
import { IntegrationError } from "@/lib/integration";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: { ...publicHeaders(),
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
}

export async function POST(request: Request) {
  const headers = publicHeaders();
  try {
    const contentType = request.headers.get("content-type") ?? "";
    const raw = await boundedBody(request, 4096);
    if (contentType.startsWith("application/x-www-form-urlencoded")) {
      await handleTwilioForm(raw, request.headers.get("x-twilio-signature") ?? "", new URL(request.url).searchParams);
      return new Response("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response/>", {
        headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    const origin = request.headers.get("origin");
    if (!origin || origin !== storefrontOrigin() || !contentType.startsWith("application/json"))
      throw new IntegrationError("Sign up from the bakery website.", 403);
    const number = usPhone.safeParse(process.env.BAKERY_SMS_START_NUMBER);
    if (!smsSignupEnabled() || !number.success)
      throw new IntegrationError("Text alerts are unavailable.", 503);
    const input = z.object({ phone: usPhone, consent: z.literal(true) }).parse(JSON.parse(raw));
    await requestSmsConsent(input.phone, origin);
    return Response.json({ message: "Text START to " + number.data + " to confirm your order alerts." }, { headers });
  } catch (error) { return bakeryFailure(error, headers); }
}
