import { randomUUID } from "node:crypto";
import { z } from "zod";
import { bakeryFailure, bakeryRpc, bakeryWorkspace, boundedBody, privateHeaders, requireBakeryMember, serverClient } from "@/lib/bakery-server";
import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { IntegrationError } from "@/lib/integration";
import {
  canPublishProductPhotos, deliveryBucket, deliveryPath, exposeGallery, photoAction, photoSizes,
  publicGallery, publicPhotoOrigin, readPhotoBridge, sourceBucket, websitePhotoBridge,
  type GalleryEntry, type PublicGallery,
} from "@/lib/bakery-product-photos";
import { renderProductPhoto } from "@/lib/product-photo-processing";
import fallbackProducts from "@/lib/website-photo-products.json";

export const maxDuration = 60;

type Gallery = {
  productId: string; revision: number; live: GalleryEntry[]; liveRevision: string | null;
};
type Snapshot = { photos: object[]; galleries: Gallery[] };
type Prepared = { entries: GalleryEntry[]; sources: { id: string; renderPath: string }[] };

async function snapshot(actor: string) {
  return bakeryRpc<Snapshot>("bakery_photo_snapshot", { p_actor: actor });
}

async function privateState(actor: string) {
  const enabled = bakeryFeatureEnabled("PRODUCT_PHOTOS");
  const canPublish = canPublishProductPhotos(actor);
  const [galleryState, website] = await Promise.all([
    enabled ? snapshot(actor) : { photos: [], galleries: [] },
    enabled ? readPhotoBridge() : null,
  ]);
  const site = websitePhotoBridge();
  return Response.json({
    enabled, canPublish, storefrontUrl: site ? new URL(".",site).href : null,
    products: website?.products ?? fallbackProducts,
    ...galleryState,
  },{ headers: privateHeaders });
}

export async function GET(request: Request) {
  try { return await privateState(await requireBakeryMember(request)); }
  catch (error) { return bakeryFailure(error); }
}

async function storeOriginal(input: Extract<z.infer<typeof photoAction>, { action: "register" }>, actor: string) {
  const stem = `${bakeryWorkspace()}/product-photos/${input.id}/`;
  const storage = serverClient().storage.from(sourceBucket);
  for (const name of ["original","render","thumb"]) {
    const { data, error } = await storage.exists(stem+name);
    if (error || !data) throw new IntegrationError("Finish uploading this photo before saving it.",409);
  }
  await bakeryRpc("bakery_photo_register",{ p_actor:actor,p_input:input });
}

async function verifyWebsite(product: string, release: string, actor: string) {
  const origin = publicPhotoOrigin();
  if (!origin) return false;
  const [website, providerRows] = await Promise.all([readPhotoBridge(product),bakeryRpc<PublicGallery[]>("bakery_photo_public_feed",{ p_product:product })]);
  const item = providerRows.find((g) => g.productId===product && g.revision===release);
  const result = website?.galleries.find((g) => g.productId===product && g.revision===release);
  if (!website?.connected || !item || !result || !website.products.some(({ id }) => id===product)) return false;
  const expected = exposeGallery(publicGallery.parse(item),origin);
  if (result.photos.length!==expected.photos.length || result.photos.some((photo,i) => {
    const e=expected.photos[i];
    return photo.id!==e.id || photo.alt!==e.alt || photo.position!==e.position || photo.primary!==e.primary ||
      photo.thumbnail.url!==e.thumbnail.url || photo.portrait.url!==e.portrait.url;
  })) return false;
  try {
    const checks = await Promise.all(result.photos.flatMap((photo) => [photo.thumbnail.url,photo.portrait.url]).map(async (url) => {
      const response = await fetch(url,{ method:"HEAD",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4500) });
      return response.ok && response.headers.get("content-type")==="image/webp";
    }));
    if (checks.some((success) => !success)) return false;
    await bakeryRpc("bakery_photo_verify",{ p_actor:actor,p_product:product,p_release:release });
    return true;
  } catch { return false; }
}

async function publish(actor: string, product: string, revision: number, restore: string | null) {
  if (!canPublishProductPhotos(actor)) throw new IntegrationError("Website publishing is not connected for this account.",403);
  const website = await readPhotoBridge(product);
  if (!website?.connected || !website.products.some(({ id }) => id===product))
    throw new IntegrationError("The website gallery is unavailable. Your draft is saved.",503);

  const args = { p_actor:actor,p_product:product,p_revision:revision,p_restore:restore };
  const prepared = await bakeryRpc<Prepared>("bakery_photo_prepare",args);
  const client = serverClient();
  const workspace = bakeryWorkspace();
  const release = randomUUID();
  const delivery = client.storage.from(deliveryBucket);
  const source = client.storage.from(sourceBucket);
  const written: string[] = [];
  try {
    for (const entry of prepared.entries) {
      if (restore) {
        for (const size of photoSizes) {
          const from = deliveryPath(workspace,restore,entry.photoId,size);
          const to = deliveryPath(workspace,release,entry.photoId,size);
          const result = await delivery.copy(from,to);
          if (result.error) throw new IntegrationError("This earlier gallery could not be copied.",503);
          written.push(to);
        }
      } else {
        const asset = prepared.sources.find(({ id }) => id===entry.photoId);
        if (!asset) throw new IntegrationError("A draft photo is unavailable.",409);
        const original = await source.download(asset.renderPath);
        if (original.error || !original.data) throw new IntegrationError("A draft photo is unavailable.",409);
        const variants = await renderProductPhoto(original.data,entry.crop);
        for (const size of photoSizes) {
          const path = deliveryPath(workspace,release,entry.photoId,size);
          const result = await delivery.upload(path,variants[size],{ contentType:"image/webp",upsert:false,cacheControl:"0" });
          if (result.error) throw new IntegrationError("Could not save the website images. Your draft is saved.",503);
          written.push(path);
        }
      }
    }
  } catch (error) {
    if (written.length) await delivery.remove(written);
    throw error;
  }

  // Do not discard these objects after an ambiguous commit response. The database
  // may already name them as the live release. They remain private until referenced.
  try { await bakeryRpc("bakery_photo_commit",{ ...args,p_release:release }); }
  catch (error) {
    if (error instanceof IntegrationError && error.status===409 && written.length) await delivery.remove(written);
    throw error;
  }
  // The release can be retried separately if the storefront is temporarily unavailable.
  await verifyWebsite(product,release,actor).catch(() => false);
}

export async function POST(request: Request) {
  try {
    const actor=await requireBakeryMember(request);
    if (!bakeryFeatureEnabled("PRODUCT_PHOTOS")) throw new IntegrationError("Website photo drafts are unavailable.",503);
    const input=photoAction.parse(JSON.parse(await boundedBody(request)));
    switch (input.action) {
      case "register":
        await storeOriginal(input,actor);
        break;
      case "reuse":
        await bakeryRpc("bakery_photo_register",{ p_actor:actor,p_input:input });
        break;
      case "save": {
        const bridge=await readPhotoBridge(input.productId);
        if (!(bridge?.products ?? fallbackProducts).some(({ id }) => id===input.productId))
          throw new IntegrationError("Choose a product from the website catalog.",409);
        await bakeryRpc("bakery_photo_save",{ p_actor:actor,p_product:input.productId,p_revision:input.revision,p_entries:input.entries });
        break;
      }
      case "publish":
      case "restore":
        await publish(actor,input.productId,input.revision,input.action==="restore"?input.publicationId:null);
        break;
      case "verify": {
        if (!canPublishProductPhotos(actor)) throw new IntegrationError("Website publishing is not connected for this account.",403);
        const gallery=(await snapshot(actor)).galleries.find((g) => g.productId===input.productId && g.revision===input.revision);
        if (!gallery?.liveRevision) throw new IntegrationError("Reload the gallery before checking the website.",409);
        if (!await verifyWebsite(input.productId,gallery.liveRevision,actor))
          throw new IntegrationError("The website has not confirmed this gallery yet. Your draft is saved.",503);
        break;
      }
    }
    return await privateState(actor);
  } catch (error) { return bakeryFailure(error); }
}
