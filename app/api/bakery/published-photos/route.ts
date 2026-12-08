import { z } from "zod";
import { bakeryFailure, bakeryRpc } from "@/lib/bakery-server";
import { exposeGallery, productId, productPhotoPublicationEnabled, publicGallery, publicPhotoOrigin } from "@/lib/bakery-product-photos";

const headers = { "Cache-Control": "no-store" };
export async function GET(request: Request) {
  if (!productPhotoPublicationEnabled()) return Response.json({ galleries: [] }, { status: 503,headers });
  try {
    const selected = new URL(request.url).searchParams.get("product");
    const product = selected===null ? null : productId.parse(selected);
    const data=z.array(publicGallery).max(250).parse(await bakeryRpc("bakery_photo_public_feed",{ p_product:product }));
    return Response.json({ galleries: data.map((g) => exposeGallery(g,publicPhotoOrigin()!)) },{ headers });
  } catch (error) { return bakeryFailure(error,headers); }
}
