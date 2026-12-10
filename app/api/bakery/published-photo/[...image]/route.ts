import { z } from "zod";
import { bakeryRpc, bakeryWorkspace, serverClient } from "@/lib/bakery-server";
import { bodyLimits, deliveryBucket, deliveryPath, productId, productPhotoPublicationEnabled } from "@/lib/bakery-product-photos";

const imagePath=z.tuple([productId,z.uuid(),z.uuid(),z.enum(["thumb","portrait"])]);
const missing=()=>new Response(null,{ status:404,headers:{ "Cache-Control":"no-store" } });
type Context={ params:Promise<{ image:string[] }> };

async function respond(context: Context, head: boolean) {
  if (!productPhotoPublicationEnabled()) return missing();
  const parsed=imagePath.safeParse((await context.params).image);
  if (!parsed.success) return missing();
  const [product,release,photo,size]=parsed.data;
  try {
    if (!await bakeryRpc<boolean>("bakery_photo_is_deliverable",{p_product:product,p_release:release,p_photo:photo})) return missing();
    const asset=await serverClient().storage.from(deliveryBucket).download(deliveryPath(bakeryWorkspace(),release,photo,size));
    if (asset.error || !asset.data || !asset.data.size || asset.data.size>bodyLimits.maxDelivery) return missing();
    return new Response(head ? null : asset.data,{
      headers: {
        "Content-Type":"image/webp",
        "Content-Length":String(asset.data.size),
        "Cache-Control":"public, max-age=30, must-revalidate",
        "X-Content-Type-Options":"nosniff",
      },
    });
  } catch { return missing(); }
}

export async function GET(_: Request, context: Context) { return respond(context,false); }
export async function HEAD(_: Request, context: Context) { return respond(context,true); }
