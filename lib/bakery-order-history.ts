import { z } from "zod";
import { orderLine, variantId, type Order } from "./bakery-orders";
import type { OrderMaterialCost } from "./bakery-finance";

export const orderViews = [
  ["upcoming", "Upcoming"], ["today", "Today’s pickups"], ["new", "New"], ["preparing", "Preparing"],
  ["ready", "Ready"], ["completed", "Completed"], ["canceled", "Canceled"], ["refunded", "Refunded"],
  ["review", "Needs review"], ["all", "All orders"],
] as const;
const viewValues = orderViews.map(([value]) => value);
export const historyFilter = z.object({
  view: z.enum(viewValues).default("upcoming"), query: z.string().trim().max(100).default(""),
  date: z.union([z.iso.date(), z.literal("")]).default(""),
  dateField: z.enum(["pickup", "placed"]).default("pickup"), page: z.coerce.number().int().min(0).max(200).default(0),
});
export const kitchenStep = z.object({
  id: z.uuid(), revision: z.number().int().min(0), next: z.enum(["preparing", "ready"]),
});
export const manualChannels = [
  ["facebook", "Facebook"], ["instagram", "Instagram"], ["text", "Text message"],
  ["phone", "Phone"], ["in_person", "In person"], ["other", "Other"],
] as const;
const manualChannel = z.enum(manualChannels.map(([value]) => value));
const money = z.number().int().min(0).max(100_000_000);
const instant = z.iso.datetime({ offset: true });
const manualOrderId = { id: z.uuid() };
const manualUpdate = { ...manualOrderId, revision: z.number().int().min(0) };
const manualOrderLine = orderLine.pick({ label: true, quantity: true }).extend({
  variantId: variantId.optional(), quantity: z.number().int().min(1).max(1000), unitCents: money.positive(),
});
export const manualOrderAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_manual"), ...manualOrderId, channel: manualChannel,
    buyer: z.string().trim().min(1).max(120), email: z.email().max(254).optional(),
    phone: z.string().trim().min(3).max(40).optional(),
    windowId: z.uuid().optional(), confirmed: z.boolean().default(false), placedAt: instant, pickup: instant, instructions: z.string().trim().min(1).max(500).optional(),
    note: z.string().trim().min(1).max(500).optional(),
    items: z.array(manualOrderLine).min(1).max(50), discountCents: money, taxCents: money.optional(), tipCents: money,
  }),
  z.object({
    action: z.literal("record_payment"), ...manualUpdate, amount: money.positive(),
    method: z.enum(["cash", "external"]), reference: z.string().trim().min(1).max(100).optional(),
    receivedAt: instant,
  }).refine((data) => data.method !== "external" || data.reference, { message: "Enter the external payment reference." }),
  z.object({ action: z.literal("confirm"), ...manualUpdate }),
  z.object({ action: z.literal("reschedule"), ...manualUpdate, pickup: instant, windowId: z.uuid().nullable().optional(),
    variants: z.record(z.string().regex(/^manual-[0-9]+$/), variantId).optional() }),
  z.object({ action: z.literal("cancel"), ...manualUpdate, reason: z.string().trim().min(3).max(240) }),
]);
export type ManualOrderAction = z.infer<typeof manualOrderAction>;
export function moneyCents(input: string) {
  const trimmed = input.trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(trimmed)) throw new Error("Enter a dollar amount with at most two decimal places.");
  const [whole, fraction = ""] = trimmed.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (cents > 100_000_000) throw new Error("Enter a smaller dollar amount.");
  return cents;
}
export type ManualPickupWindow = {
  id: string; label: string;
  slots: { pickup: string; open: boolean }[];
  variants: { id: string; label: string; remaining: number }[];
};
export type ManualOrderDetails = {
  channel: (typeof manualChannels)[number][0]; placed_at: string; phone: string | null;
  instructions: string | null; internal_note: string | null;
  subtotal: number; tax_cents: number | null; discount_cents: number; tip_cents: number;
  payment_method: "cash" | "external" | null; payment_reference: string | null; received_at: string | null;
  cancellation_reason: string | null;
};
export type HistoryFilter = z.infer<typeof historyFilter>;
export type OrderHistoryRow = Order & {
  manual_channel?: ManualOrderDetails["channel"] | null;
  square_order_id: string | null; placed_at: string | null; kitchen_state: "new" | "preparing" | "ready";
  kitchen_revision: number; square_fulfillment_state: string | null;
};
export type OrderHistoryDetail = Omit<OrderHistoryRow, "placed_at" | "items"> & {
  items: (Order["items"][number] & { unitCents?: number })[];
  email: string | null; payment_id: string | null; payment_updated_at: string | null;
  manual?: ManualOrderDetails | null;
  window_id?: string | null;
  audit?: { action: string; at: string }[];
  materialCost?: OrderMaterialCost | null;
  provider: {
    placedAt: string | null; paymentCreatedAt: string | null; phone: string | null; instructions: string | null;
    subtotalCents: number | null; taxCents: number | null; discountCents: number | null; tipCents: number | null;
    serviceChargeCents: number | null;
    lines: { id: string; variationId: string | null; note: string | null; grossCents?: number | null;
      modifiers: { id: string; name: string | null; quantity: string | null }[] }[];
  } | null;
};
