import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runMailJobs } from "../lib/bakery-mail";
import { bakeryRpc, liveAvailability } from "../lib/bakery-server";

vi.mock("../lib/bakery-server", () => ({ bakeryRpc: vi.fn(), liveAvailability: vi.fn() }));
const id = "11111111-1111-4111-8111-111111111111";
const provider = "22222222-2222-4222-8222-222222222222";
const body = { id, open: true, revision: 1, closesAt: "2026-12-10T22:00:00Z",
  slots: ["2026-12-12T15:00:00Z"], variants: [{ id: "cookie", label: "Cookie", price: 2400, available: true }] };

beforeEach(() => {
  for (const [key, value] of Object.entries({
    BAKERY_ENABLE_BROADCASTS: "1", BAKERY_ENABLE_PAID_ALERTS: "",
    BAKERY_RESEND_API_KEY: "fake", BAKERY_MAIL_FROM: "Bakery <from@example.test>", BAKERY_REPLY_TO: "reply@example.test",
    BAKERY_RESEND_SEGMENT_ID: id, BAKERY_MENU_URL: "https://example.test/menu",
  })) vi.stubEnv(key, value);
  vi.mocked(liveAvailability).mockResolvedValue(body);
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function queue(jobStatus = "pending", providerId: string | null = null) {
  let status = jobStatus;
  let draft = providerId;
  vi.mocked(bakeryRpc).mockImplementation(async (name, input) => {
    if (name === "bakery_pending_jobs") return ["pending", "failed", "sending"].includes(status) ?
      [{ id, kind: "orders_open", reference: id, status, provider_id: draft }] as never : [] as never;
    if (name === "bakery_job_step") {
      if (status !== input?.p_expected) return false as never;
      status = String(input.p_next);
      if (input.p_provider) draft = String(input.p_provider);
      return true as never;
    }
    return null as never;
  });
  return () => status;
}

it("does not send a draft if the selected window closed", async () => {
  const status = queue();
  vi.mocked(liveAvailability).mockResolvedValue({ open: false, slots: [], variants: [] });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await runMailJobs();
  expect(status()).toBe("skipped");
  expect(fetch).not.toHaveBeenCalled();
});

it("uses one draft and never repeats an ambiguous send after provider reconciliation", async () => {
  const status = queue();
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: provider }))
    .mockRejectedValueOnce(new Error("response lost"))
    .mockResolvedValueOnce(Response.json({ status: "sent" }));
  vi.stubGlobal("fetch", fetch);
  await runMailJobs();
  expect(status()).toBe("sending");
  await runMailJobs();
  expect(status()).toBe("sent");
  await runMailJobs();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "https://api.resend.com/broadcasts",
    "https://api.resend.com/broadcasts/" + provider + "/send",
    "https://api.resend.com/broadcasts/" + provider,
  ]);
  expect(JSON.parse(fetch.mock.calls[0][1].body).html).toContain("{{{RESEND_UNSUBSCRIBE_URL}}}");
});

it("keeps ordering open if Resend rejects the send", async () => {
  const status = queue();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ id: provider }))
    .mockResolvedValueOnce(Response.json({ message: "rate limited" }, { status: 429 })));
  await runMailJobs();
  expect(status()).toBe("failed");
  expect(vi.mocked(bakeryRpc).mock.calls.every(([name]) => name !== "bakery_manage")).toBe(true);
});
