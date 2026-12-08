import { after } from "next/server";
import { bakeryFailure, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { drainSquareWork, processSquareEvent } from "@/lib/bakery-square";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const result = await processSquareEvent(await boundedBody(request, 262144), request.headers.get("x-square-hmacsha256-signature") ?? "");
    if (result === "queued") after(async () => {
      try { await drainSquareWork(); }
      catch { console.error("Square background reconciliation will retry."); }
    });
    return Response.json({ result }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
