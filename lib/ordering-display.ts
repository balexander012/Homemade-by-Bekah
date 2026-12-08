import { z } from "zod";

const checkout = z.object({
  production: z.literal(true),
  verification: z.literal(false),
  review: z.literal(false),
  closesAt: z.iso.datetime({ offset: true }),
  pickupOptions: z.array(z.iso.datetime({ offset: true })),
});

export type OrderingDisplay = { status: "open" | "closed" | "full"; closesAt: string };

export function storefrontOrderingDisplay(input: unknown, now: number): OrderingDisplay | null {
  const config = checkout.safeParse(input);
  if (!config.success) return null;
  const { closesAt, pickupOptions } = config.data;
  return { closesAt, status: Date.parse(closesAt) <= now ? "closed"
    : pickupOptions.some((slot) => Date.parse(slot) > now) ? "open" : "full" };
}

export async function readLegacyStorefrontStatus(): Promise<OrderingDisplay | null> {
  try {
    const response = await fetch("https://madebybekah.com/checkout/index.php?route=config", {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(2500),
    });
    return response.ok ? storefrontOrderingDisplay(await response.json(), Date.now()) : null;
  } catch {
    return null;
  }
}
