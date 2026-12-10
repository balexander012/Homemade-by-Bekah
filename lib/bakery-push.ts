import { sendNotification } from "web-push";
import { z } from "zod";

export const pushEndpoint = z.url().refine((endpoint) => {
  const url = new URL(endpoint);
  return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash &&
    (url.hostname === "fcm.googleapis.com" && url.pathname.startsWith("/fcm/send/") ||
     url.hostname === "web.push.apple.com" && url.pathname.length > 1 ||
     url.hostname === "updates.push.services.mozilla.com" && url.pathname.startsWith("/wpush/"));
}).max(1500);
export const pushSubscription = z.object({
  endpoint: pushEndpoint, keys: z.object({ p256dh: z.string().regex(/^[a-zA-Z0-9_-]{87}$/), auth: z.string().regex(/^[a-zA-Z0-9_-]{22}$/) }),
});

export async function sendBakeryPush(input: unknown, reference: string, kind: "paid" | "pickup_changed" | "canceled" = "paid") {
  const publicKey = process.env.NEXT_PUBLIC_BAKERY_VAPID_KEY;
  const privateKey = process.env.BAKERY_VAPID_PRIVATE_KEY;
  const subject = process.env.BAKERY_VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return false;
  const subscription = pushSubscription.parse(input);
  try {
    await sendNotification(subscription, JSON.stringify({ order: reference, kind }),
      { vapidDetails: { publicKey, privateKey, subject }, TTL: 3600, timeout: 7000, topic: kind[0] + reference.replaceAll("-", "").slice(0, 31) });
    return true;
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return false;
    throw error;
  }
}
