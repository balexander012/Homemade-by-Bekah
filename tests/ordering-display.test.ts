import { expect, it } from "vitest";
import { storefrontOrderingDisplay } from "../lib/ordering-display";

it("reports only live storefront capacity without treating a test or failed response as closed", () => {
  const now = Date.parse("2090-12-08T15:00:00Z");
  const payload = { production: true, verification: false, review: false,
    closesAt: "2090-12-10T11:00:00-05:00", pickupOptions: ["2090-12-12T10:15:00-05:00"] };
  expect(storefrontOrderingDisplay(payload, now)).toEqual({ status: "open", closesAt: payload.closesAt });
  expect(storefrontOrderingDisplay({ ...payload, pickupOptions: [] }, now)?.status).toBe("full");
  expect(storefrontOrderingDisplay(payload, Date.parse("2090-12-11T17:00:00Z"))?.status).toBe("closed");
  expect(storefrontOrderingDisplay({ ...payload, verification: true }, now)).toBeNull();
  expect(storefrontOrderingDisplay({ error: "temporarily unavailable" }, now)).toBeNull();
});
