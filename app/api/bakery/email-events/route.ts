import { bakeryFailure, boundedBody, privateHeaders } from "@/lib/bakery-server";
import { recordCustomerMailReceipt } from "@/lib/bakery-customer-mail";

export async function POST(request: Request) {
  try {
    const result = await recordCustomerMailReceipt(await boundedBody(request, 65536), request.headers);
    return Response.json({ result }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
