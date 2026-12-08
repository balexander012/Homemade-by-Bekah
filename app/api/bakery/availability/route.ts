import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { closedResponse, liveAvailability, publicHeaders } from "@/lib/bakery-server";

export const dynamic = "force-dynamic";
export async function GET() {
  if (!bakeryFeatureEnabled("ORDER_WINDOWS")) return closedResponse();
  try {
    return Response.json(await liveAvailability(), { headers: publicHeaders() });
  } catch { return closedResponse(); }
}
