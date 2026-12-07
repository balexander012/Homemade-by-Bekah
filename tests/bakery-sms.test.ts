import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { smsQuietHours, twilioFormSignature } from "../lib/bakery-sms";

it("verifies the exact SMS callback URL and normalized form signature", () => {
  const url = "https://preview.example.test/api/bakery/sms?job=one";
  const body = new URLSearchParams({ MessageStatus: "delivered", AccountSid: "fixture" });
  const key = "fixture-key";
  const signature = createHmac("sha1", key).update(url + "AccountSidfixtureMessageStatusdelivered").digest("base64");
  expect(twilioFormSignature(url, body, signature, key)).toBe(true);
  expect(twilioFormSignature(url.replace("one", "two"), body, signature, key)).toBe(false);
  expect(twilioFormSignature(url, new URLSearchParams({ MessageStatus: "sent", AccountSid: "fixture" }), signature, key)).toBe(false);
});
it("uses Eastern quiet hours through daylight saving changes", () => {
  expect(smsQuietHours(new Date("2026-12-07T13:59:00Z"), 9, 20)).toBe(true);
  expect(smsQuietHours(new Date("2026-12-07T14:00:00Z"), 9, 20)).toBe(false);
  expect(smsQuietHours(new Date("2026-07-07T13:00:00Z"), 9, 20)).toBe(false);
});
