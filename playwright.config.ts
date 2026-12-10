import { defineConfig, devices } from "@playwright/test";

const worker = process.env.BAKERY_TEST_WORKER === "1";
const baseURL = worker ? "http://localhost:8792" : "http://localhost:3100";
const acceptanceURL = "http://localhost:3110";
const phone = { ...devices["iPhone 13"], defaultBrowserType: "chromium" as const, viewport: { width: 390, height: 844 } };
const tablet = { ...devices["Desktop Chrome"], hasTouch: true };
const acceptance = { baseURL: acceptanceURL, serviceWorkers: "block" as const };
const notebook = "notebook.spec.ts";

export default defineConfig({
  testDir: "tests/e2e", timeout: 60000, expect: { timeout: 7000 },
  use: { baseURL, actionTimeout: 10000, trace: "retain-on-failure" },
  webServer: [
    {
      command: worker ? "npm run build:worker && wrangler dev --local --port 8792" : "npm run build && npm start -- --port 3100",
      url: baseURL, timeout: worker ? 210000 : 120000, reuseExistingServer: false,
      env: { NEXT_PUBLIC_LOCAL_DEMO: "1", NEXT_PUBLIC_BAKERY_DASHBOARD_DEMO: "1", NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "", NEXT_TELEMETRY_DISABLED: "1" },
    },
    {
      command: "npm run dev -- --port 3110", url: acceptanceURL, timeout: 120000, reuseExistingServer: false,
      env: { NEXT_PUBLIC_LOCAL_DEMO: "0", NEXT_PUBLIC_BAKERY_DASHBOARD_DEMO: "0", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:3199",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-only-anon-key", NEXT_PUBLIC_BAKERY_FINANCE_REPORT: "1",
        NEXT_PUBLIC_BAKERY_INVENTORY: "1", NEXT_PUBLIC_BAKERY_ORDER_HISTORY: "1", NEXT_PUBLIC_BAKERY_DASHBOARD: "1",
        NEXT_PUBLIC_BAKERY_PRODUCTION_BATCHES: "1", NEXT_TELEMETRY_DISABLED: "1" },
    },
  ],
  projects: [
    { name: "iPad viewport", testIgnore: notebook, use: { ...tablet, viewport: { width: 1180, height: 820 } } },
    { name: "iPhone viewport", testIgnore: notebook, use: phone },
    { name: "notebook-iphone", testMatch: notebook, use: { ...phone, ...acceptance } },
    { name: "notebook-ipad-landscape", testMatch: notebook, use: { ...tablet, viewport: { width: 1180, height: 820 }, ...acceptance } },
    { name: "notebook-ipad-portrait", testMatch: notebook, use: { ...tablet, viewport: { width: 820, height: 1180 }, ...acceptance } },
    { name: "notebook-mac", testMatch: notebook, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, ...acceptance } },
  ],
});
