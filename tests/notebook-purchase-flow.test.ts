import { afterEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CostInputs } from "../lib/notebook-costs";
import { logNotebookPurchase } from "../lib/notebook-costs-server";

const stubs = vi.hoisted(() => {
  const workspace = "10000000-0000-4000-8000-000000000001";
  return { workspace, rpc: vi.fn(), access: vi.fn(() => true) };
});
vi.mock("../lib/bakery-server", () => ({ bakeryRpc: stubs.rpc, bakeryWorkspace: () => stubs.workspace, canViewBakeryFinance: stubs.access }));
vi.mock("../lib/store", () => ({ loadWorkspace: async () => ({ library: { versions: [], approvals: {}, favorites: [] } }) }));

const context = { actor: "10000000-0000-4000-8000-000000000002", workspace: stubs.workspace, client: {} as SupabaseClient };
const initial: CostInputs = { products: [], purchases: [], conversions: [], items: [{
  id: "10000000-0000-4000-8000-000000000003", name: "Unsalted butter", unit: "g", quantity: "0",
  revision: 1, average: null, latest: null, aliases: ["Butter"], density: null, latestDate: null, kind: "ingredient",
}] };
const purchase = { item: "Butter", quantity: 4, unit: "lb", total_paid: 21.96 };

afterEach(() => { vi.unstubAllEnvs(); stubs.rpc.mockReset(); });
it("requires an exact signed preview, performs no writes during preview, and keeps the receipt identity on retry", async () => {
  vi.stubEnv("BAKERY_SUPABASE_SERVER_KEY","fictional-unit-test-signing-material");
  stubs.rpc.mockImplementation(async (name: string) => name === "bakery_notebook_cost_inputs" ? initial : null);
  expect(await logNotebookPurchase(context,{ ...purchase, confirm: true },"chatgpt")).toMatchObject({ status: "question" });

  const preview = await logNotebookPurchase(context,purchase,"chatgpt");
  expect(preview).toMatchObject({ status: "preview", message: expect.stringContaining("$5.49/lb") });
  expect(stubs.rpc.mock.calls.map(([name]) => name)).toEqual(["bakery_notebook_cost_inputs"]);
  if (preview.status !== "preview") throw new Error("Preview expected");

  const confirm = { ...purchase, confirm: true, preview_token: preview.preview_token };
  expect(await logNotebookPurchase(context,{ ...confirm, total_paid: 500.01 },"chatgpt")).toMatchObject({ status: "question" });
  expect(await logNotebookPurchase(context,confirm,"app")).toMatchObject({ status: "question" });
  expect(await logNotebookPurchase(context,confirm,"chatgpt")).toMatchObject({ status: "saved" });
  expect(await logNotebookPurchase(context,confirm,"chatgpt")).toMatchObject({ status: "saved" });
  const writes = stubs.rpc.mock.calls.filter(([name]) => name === "bakery_log_notebook_purchase");
  expect(writes).toHaveLength(2);
  expect(writes[0][1].p_id).toBe(writes[1][1].p_id);
  expect(writes[0][1].p_data).toMatchObject({ baseQuantity: "1814.36948", cents: "2196", source: "chatgpt" });

  expect(await logNotebookPurchase(context,{ ...purchase, item: "Ounces of flour" },"chatgpt"))
    .toMatchObject({ status: "question", choices: ["Unsalted butter"] });
});
