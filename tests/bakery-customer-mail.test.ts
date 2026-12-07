import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { customerMessage, verifyResendWebhook } from "../lib/bakery-customer-mail";

it("verifies the raw provider payload and rejects replayed timestamps", () => {
  const event = "msg_fixture_001";
  const now = 1796690000000;
  const time = String(now / 1000);
  const payload = '{"type":"email.delivered"}';
  const key = Buffer.from("fixture-webhook-verification-key");
  const secret = "whsec_" + key.toString("base64");
  const sig = createHmac("sha256", key).update(event + "." + time + "." + payload).digest("base64");
  const headers = new Headers({ "svix-id": event, "svix-timestamp": time, "svix-signature": "v1,not-a-match v1," + sig });
  expect(verifyResendWebhook(payload, headers, secret, now)).toBe(event);
  expect(verifyResendWebhook(payload + " ", headers, secret, now)).toBeNull();
  expect(verifyResendWebhook(payload, headers, secret, now + 301_000)).toBeNull();
});

it("renders a transactional receipt with escaped customer details and no pickup address after cancellation", () => {
  const fixture = { order: "fixture-order", payload: {
    buyer: "<Buyer>", pickup: "2026-12-12T15:00:00Z", total: 1000, refund: 0,
    items: [{ name: "Sourdough <test>", quantity: 1 }],
  } };
  const business = { replyTo: "bakery@example.test", instructions: "Private pickup address" };
  const confirmation = customerMessage({ kind: "confirmation", ...fixture }, business);
  expect(confirmation.html).toContain("&lt;Buyer&gt;");
  expect(confirmation.html).toContain("Sourdough &lt;test&gt;");
  expect(confirmation.html).toContain("Private pickup address");
  expect(customerMessage({ kind: "canceled", ...fixture }, business).html).not.toContain("Private pickup address");
});
