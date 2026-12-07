import { closedResponse, liveAvailability, publicHeaders } from "@/lib/bakery-server";

export const dynamic = "force-dynamic";
export async function GET() {
  if (process.env.BAKERY_ENABLE_ORDER_WINDOWS !== "1") return closedResponse();
  try {
    return Response.json(await liveAvailability(), { headers: publicHeaders() });
  } catch { return closedResponse(); }
}
