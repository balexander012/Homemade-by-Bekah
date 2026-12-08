import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import * as server from "../lib/bakery-server";
import { runWindowSms, smsQuietHours, twilioFormSignature } from "../lib/bakery-sms";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

function deliveryFixture(eligible: boolean) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T15:00:00Z"));
  for (const [key, value] of Object.entries({
    VERCEL_ENV: "production",
    BAKERY_ENABLE_SMS_MARKETING: "1",
    BAKERY_SMS_SENDER_VERIFIED: "1",
    BAKERY_TWILIO_ACCOUNT: "AC" + "a".repeat(32),
    BAKERY_TWILIO_SERVICE: "MG" + "b".repeat(32),
    BAKERY_TWILIO_AUTH_TOKEN: "fixture",
    BAKERY_SMS_WEBHOOK_URL: "https://bakery.example.test/api/bakery/sms",
    BAKERY_MENU_URL: "https://bakery.example.test/menu",
    BAKERY_SMS_FIRST_HOUR: "9",
    BAKERY_SMS_LAST_HOUR: "20",
  })) vi.stubEnv(key, value);
  vi.spyOn(server, "liveAvailability").mockResolvedValue({
    open: true, id: "window", closesAt: "2026-12-07T23:00:00Z",
    slots: ["2026-12-09T19:00:00Z"],
    variants: [{ id: "cookies", label: "Cookies", price: 1000, available: true }],
  });
  const rpc = vi.spyOn(server, "bakeryRpc")
    .mockResolvedValueOnce({ id: "job", lease: "lease", phone: "+12025550103", kind: "open", window: "window" })
    .mockResolvedValueOnce(eligible)
    .mockResolvedValue(null);
  const provider = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
  vi.stubGlobal("fetch", provider);
  return { rpc, provider, deadline: Date.now() + 35_000 };
}

it("does not send a claimed SMS after the final consent or window check fails", async () => {
  const { rpc, provider, deadline } = deliveryFixture(false);
  await runWindowSms(deadline);
  expect(rpc).toHaveBeenCalledWith("bakery_prepare_window_sms", { p_id: "job", p_lease: "lease", p_retry: false });
  expect(provider).not.toHaveBeenCalled();
});

it("requeues a Twilio 429 without attempting another submission in the same run", async () => {
  const { rpc, provider, deadline } = deliveryFixture(true);
  await runWindowSms(deadline);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    "bakery_claim_window_sms", "bakery_prepare_window_sms", "bakery_prepare_window_sms",
  ]);
  expect(rpc).toHaveBeenLastCalledWith("bakery_prepare_window_sms", { p_id: "job", p_lease: "lease", p_retry: true });
});
