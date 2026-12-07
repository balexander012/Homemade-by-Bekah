import { z } from "zod";
import type { Order } from "./bakery-orders";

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
export type HistoryFilter = z.infer<typeof historyFilter>;
export type OrderHistoryRow = Order & {
  square_order_id: string | null; placed_at: string | null; kitchen_state: "new" | "preparing" | "ready";
  kitchen_revision: number; square_fulfillment_state: string | null;
};
export type OrderHistoryDetail = Omit<OrderHistoryRow, "placed_at"> & {
  email: string | null; payment_id: string | null; payment_updated_at: string | null;
  provider: {
    placedAt: string | null; paymentCreatedAt: string | null; phone: string | null; instructions: string | null;
    subtotalCents: number | null; taxCents: number | null; discountCents: number | null; tipCents: number | null;
    serviceChargeCents: number | null;
    lines: { id: string; variationId: string | null; note: string | null;
      modifiers: { id: string; name: string | null; quantity: string | null }[] }[];
  } | null;
};
