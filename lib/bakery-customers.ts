import { z } from "zod";

export const customerFilter = z.object({
  query: z.string().trim().max(120).default(""),
  page: z.coerce.number().int().min(0).max(200).default(0),
});
export const customerUpdate = z.discriminatedUnion("action", [
  z.object({ action: z.literal("link_order"), order: z.uuid(), customer: z.uuid().optional() }),
  z.object({
    action: z.literal("update"), id: z.uuid(), revision: z.number().int().min(0),
    name: z.string().trim().min(1).max(120),
    email: z.email().max(254).optional(), phone: z.string().trim().min(3).max(40).optional(),
    note: z.string().trim().min(1).max(500).optional(),
  }),
]);
export type CustomerRow = {
  id: string; name: string; email: string | null; phone: string | null; square_id: string | null;
};
export type CustomerProfile = CustomerRow & {
  note: string | null; revision: number; completed: number; upcoming: number;
  emailConsent: "pending" | "confirmed" | "unsubscribed" | null;
  smsConsent: "pending" | "confirmed" | "stopped" | null;
  orders: {
    id: string; status: string; pickup_at: string; picked_up_at: string | null; cancelled_at: string | null;
    items: string[];
  }[];
};

export type CustomerSubscriberOverview = {
  email: number;
  sms: number;
  emailSending: boolean;
  smsSending: boolean;
};
