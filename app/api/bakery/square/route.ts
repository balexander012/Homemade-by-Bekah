import { bakeryFailure, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { processSquareEvent } from "@/lib/bakery-square";

export async function POST(request: Request) {
  try {
    const result = await processSquareEvent(await boundedBody(request, 262144), request.headers.get("x-square-hmacsha256-signature") ?? "");
    return Response.json({ result }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
