import { z } from "zod";
import { bakeryDeploymentEnv, bakeryFeatureEnabled } from "./deployment-config";

export const sourceBucket = "baking-photos";
export const deliveryBucket = "baking-product-delivery";
export const productId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/);
export const photoCrop = z.object({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1), zoom: z.number().min(1).max(4),
  rotation: z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)]),
});
const entry = z.object({ photoId: z.uuid(), alt: z.string().trim().min(1).max(200), crop: photoCrop });
const galleryTarget = { productId, revision: z.number().int().min(0) };
export const photoAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("register"), id: z.uuid(), filename: z.string().trim().min(1).max(255),
    caption: z.string().max(300), width: z.number().int().min(1).max(20000), height: z.number().int().min(1).max(20000) }),
  z.object({ action: z.literal("reuse"), id: z.uuid(), recipePhotoId: z.uuid() }),
  z.object({ action: z.literal("save"), ...galleryTarget, entries: z.array(entry).max(8) }),
  z.object({ action: z.literal("publish"), ...galleryTarget }),
  z.object({ action: z.literal("restore"), ...galleryTarget, publicationId: z.uuid() }),
  z.object({ action: z.literal("verify"), ...galleryTarget }),
]);

export const websiteProduct = z.object({
  id: productId, label: z.string().min(1).max(150),
  description: z.string().max(1200).optional(), priceCents: z.number().int().min(0).max(10000000).optional(),
});
const delta = {
  id: z.uuid(), alt: z.string().min(1).max(200), position: z.number().int().min(1).max(8), primary: z.boolean(),
};
export const publicGallery = z.object({
  productId, revision: z.uuid(), publishedAt: z.string(), photos: z.array(z.object(delta)).max(8),
});
const publicImage = z.object({ url: z.url(), width: z.number().int().positive(), height: z.number().int().positive() });
export const websiteGallery = publicGallery.extend({ photos: z.array(z.object({ ...delta, thumbnail: publicImage, portrait: publicImage })).max(8) });
export const websitePhotoFeed = z.object({ galleries: z.array(websiteGallery).max(250) });
const bridgeFeed = websitePhotoFeed.extend({ connected: z.boolean(), products: z.array(websiteProduct).max(250) });

export type GalleryEntry = z.infer<typeof entry>;
export type PhotoSize = "thumb" | "portrait";
export type PublicGallery = z.infer<typeof publicGallery>;
export type WebsiteGallery = z.infer<typeof websiteGallery>;

export const photoDimensions = { portrait: [960, 1200], thumb: [240, 240] } as const;
export const bodyLimits = { maxSource: 15 * 1024 * 1024, maxDelivery: 2 * 1024 * 1024 };
export const photoSizes: readonly PhotoSize[] = ["thumb","portrait"];

export function deliveryPath(workspace: string, release: string, photo: string, size: PhotoSize) {
  return `${workspace}/${release}/${photo}/${size}.webp`;
}

export function publicPhotoOrigin() {
  const raw = process.env.BAKERY_PRODUCT_PHOTOS_APP_ORIGIN || process.env.BAKERY_APP_ORIGIN;
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || parsed.origin + "/" !== parsed.href || parsed.port) return null;
    return parsed.origin;
  } catch { return null; }
}

export function websitePhotoBridge() {
  const raw = process.env.BAKERY_PRODUCT_PHOTOS_STOREFRONT_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
        !/^\/(?:[a-z0-9-]+\/)*product-photos\.php$/.test(url.pathname)) return null;
    const isProduction = /^(?:www\.)?madebybekah\.com$/.test(url.hostname) && url.pathname === "/product-photos.php";
    const deployment = bakeryDeploymentEnv();
    if ((deployment === "production" && !isProduction) || (deployment === "preview" && isProduction)) return null;
    return url;
  } catch { return null; }
}

export function productPhotoPublicationEnabled() {
  return bakeryFeatureEnabled("PRODUCT_PHOTOS") && bakeryFeatureEnabled("PRODUCT_PHOTO_PUBLICATION") && Boolean(publicPhotoOrigin());
}

export function canPublishProductPhotos(actor: string) {
  const ids = process.env.BAKERY_PRODUCT_PHOTO_PUBLISHER_IDS?.split(",").map((id) => id.trim()) ?? [];
  return productPhotoPublicationEnabled() && Boolean(websitePhotoBridge()) && ids.includes(actor);
}

export function exposeGallery(input: PublicGallery, origin: string): WebsiteGallery {
  return { ...input, photos: input.photos.map((item) => {
    const variants = (size: PhotoSize) => {
      const url = `${origin}/api/bakery/published-photo/${input.productId}/${input.revision}/${item.id}/${size}`;
      const [width,height] = photoDimensions[size];
      return { url, width, height };
    };
    return { ...item, thumbnail: variants("thumb"), portrait: variants("portrait") };
  }) };
}

export async function readPhotoBridge(product?: string) {
  const url = websitePhotoBridge();
  if (!url) return null;
  if (product) url.searchParams.set("product", product);
  try {
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4500) });
    if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("application/json")) return null;
    const reader = response.body.getReader();
    const text = new TextDecoder("utf-8", { fatal: true });
    let count = 0, result = "";
    for (;;) {
      const fragment = await reader.read();
      if (fragment.done) break;
      count += fragment.value.byteLength;
      if (count > 500_000) { await reader.cancel(); return null; }
      result += text.decode(fragment.value, { stream: true });
    }
    return bridgeFeed.parse(JSON.parse(result + text.decode()));
  } catch { return null; }
}
