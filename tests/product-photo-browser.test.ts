import { describe, expect, it } from "vitest";
import { cropRect, defaultCrop } from "@/lib/recipe-photos";
import { moveGalleryPhoto, photoContentType, photoFrames, photoStatus, studioOriginal, validateStudioPhoto,
  type Gallery, type GalleryEntry, type StudioPhoto } from "@/lib/product-photo-browser";

const photo = { id: "one", alt: "Country loaf", crop: defaultCrop };
const otherPhoto = { id: "two", alt: "Sliced country loaf", crop: defaultCrop };
const gallery: Gallery = {
  productId: "bread", revision: 2, draft: [{ ...otherPhoto, photoId: otherPhoto.id }], live: [{ ...photo, photoId: photo.id }],
  liveRevision: "published", verifiedAt: null, publishedAt: "2026-12-08T10:00:00Z", history: [],
};

describe("private product photography", () => {
  it("keeps uploads private and calls an unverified website publication a draft", () => {
    expect(photoStatus("new", [gallery])).toBe("Private");
    expect(photoStatus("one", [gallery])).toBe("Draft");
    expect(photoStatus("two", [gallery])).toBe("Draft");
    expect(photoStatus("one", [{ ...gallery, verifiedAt: "2026-12-08T10:03:00Z" }])).toBe("Live");
  });

  it("moves the selected cover without mutating the saved order or losing its crop", () => {
    const entries: GalleryEntry[] = [
      { photoId: photo.id, alt: photo.alt, crop: photo.crop },
      { photoId: otherPhoto.id, alt: otherPhoto.alt, crop: { ...otherPhoto.crop, x: 0.7 } },
    ];
    expect(moveGalleryPhoto(entries, "two", 0)).toEqual([entries[1], entries[0]]);
    expect(moveGalleryPhoto(entries, "two", 5)).toEqual(entries);
    expect(entries[0].photoId).toBe("one");
  });

  it("retains camera originals and previews from the normalized private file", () => {
    const stored: StudioPhoto = { id: "one", path: "workspace/product-photos/one/original", thumbPath: null,
      caption: "", width: 100, height: 100, createdAt: "", recipePhotoId: null };
    expect(studioOriginal(stored)).toBe("workspace/product-photos/one/render");
    expect(studioOriginal({ ...stored, recipePhotoId: "old-recipe-photo", path: "workspace/recipes/loaf-full.webp" }))
      .toBe("workspace/recipes/loaf-full.webp");
    const heic = new File(["photo"], "camera.HEIC");
    expect(photoContentType(heic)).toBe("image/heic");
    expect(() => validateStudioPhoto(new File(["file"], "document.txt"))).toThrow("Choose a JPEG");
  });

  it("uses distinct storefront frames while retaining the existing recipe crop", () => {
    const landscape = { w: 800, h: 600 };
    const centered = cropRect(landscape.w, landscape.h, defaultCrop, photoFrames.menu);
    expect(centered).toEqual({ left: 100, top: 0, cw: 600, ch: 600 });
    expect(cropRect(landscape.w, landscape.h, { ...defaultCrop, x: 1 }, photoFrames.featured))
      .toEqual({ left: 320, top: 0, cw: 480, ch: 600 });
    expect(cropRect(1600, 900, defaultCrop)).toEqual({ left: 0, top: 0, cw: 1600, ch: 900 });
  });
});
