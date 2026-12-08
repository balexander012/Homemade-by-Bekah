import type { GalleryEntry, PhotoSize } from "./bakery-product-photos";
import { bodyLimits, photoDimensions } from "./bakery-product-photos";
import { IntegrationError } from "./integration";

export function productCrop(width: number, height: number, crop: GalleryEntry["crop"], size: PhotoSize) {
  const [w, h] = photoDimensions[size];
  const scale = Math.max(w / width, h / height) * crop.zoom;
  const cw = Math.min(width, Math.max(1, Math.round(w / scale)));
  const ch = Math.min(height, Math.max(1, Math.round(h / scale)));
  return {
    left: Math.max(0, Math.min(width - cw, Math.round(crop.x * width - cw / 2))),
    top: Math.max(0, Math.min(height - ch, Math.round(crop.y * height - ch / 2))),
    width: cw, height: ch,
  };
}

export async function renderProductPhoto(blob: Blob, crop: GalleryEntry["crop"]) {
  const { default: sharp } = await import("sharp");
  if (!blob.size || blob.size > bodyLimits.maxSource)
    throw new IntegrationError("A photo is too large to publish.", 413);
  try {
    const input = Buffer.from(await blob.arrayBuffer());
    const options = { failOn: "error" as const, limitInputPixels: 25_000_000, animated: false };
    const metadata = await sharp(input, options).metadata();
    if (!metadata.format || !["jpeg","webp","png"].includes(metadata.format) || (metadata.pages ?? 1) > 1)
      throw new Error("unsupported image");
    const oriented = await sharp(input, options).autoOrient().rotate(crop.rotation).resize({
      width: 2048, height: 2048, fit: "inside", withoutEnlargement: true,
    }).raw().toBuffer({ resolveWithObject: true });
    async function variant(size: PhotoSize, quality: number) {
      const [width,height] = photoDimensions[size];
      const image = sharp(oriented.data, {
        raw: { width: oriented.info.width, height: oriented.info.height, channels: oriented.info.channels },
      }).extract(productCrop(oriented.info.width, oriented.info.height, crop, size));
      const output = await image.resize(width,height,{fit:"fill"}).webp({ quality }).toBuffer();
      if (output.byteLength > bodyLimits.maxDelivery) throw new Error("oversized delivery");
      return output;
    }
    const portrait = await variant("portrait",81);
    const thumb = await variant("thumb",79);
    return { portrait, thumb };
  } catch {
    throw new IntegrationError("A photo could not be processed. Choose it again or replace it.", 422);
  }
}
