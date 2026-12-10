"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { decode, renderPrivateSource, type Crop } from "./recipe-photos";

export type GalleryEntry = { photoId: string; alt: string; crop: Crop };
export type StudioPhoto = {
  id: string;
  path: string;
  thumbPath: string | null;
  caption: string;
  width: number;
  height: number;
  recipePhotoId: string | null;
  createdAt: string;
};
export type StudioProduct = { id: string; label: string; description?: string; priceCents?: number };
export type Gallery = {
  productId: string;
  revision: number;
  draft: GalleryEntry[];
  live: GalleryEntry[];
  liveRevision: string | null;
  publishedAt: string | null;
  verifiedAt: string | null;
  history: { id: string; publishedAt: string }[];
};
export type StudioRecords = {
  enabled: boolean;
  canPublish: boolean;
  storefrontUrl?: string | null;
  products: StudioProduct[];
  photos: StudioPhoto[];
  galleries: Gallery[];
};
export type StudioAction =
  | { action: "register"; id: string; filename: string; width: number; height: number; caption: string }
  | { action: "reuse"; id: string; recipePhotoId: string }
  | { action: "save"; productId: string; revision: number; entries: GalleryEntry[] }
  | { action: "publish" | "verify"; productId: string; revision: number }
  | { action: "restore"; productId: string; revision: number; publicationId: string };
export type PendingPhoto = { id: string; file: File };

export const studioPhotoEndpoint = "product-photos";
export const maxGalleryPhotos = 8;
export const photoFrames = { featured: [4, 5] as const, menu: [1, 1] as const };

const maxOriginalBytes = 15 * 1024 * 1024;
const supportedTypes: Readonly<Record<string, string>> = {
  jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif",
};

export function photoContentType(file: File) {
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  return Object.values(supportedTypes).includes(file.type) ? file.type : supportedTypes[extension];
}

export function validateStudioPhoto(file: File) {
  if (!photoContentType(file)) throw new Error("Choose a JPEG, PNG, WebP or HEIC photo.");
  if (!file.size) throw new Error(`${file.name} is empty.`);
  if (file.size > maxOriginalBytes) throw new Error(`${file.name} is larger than the 15 MB limit.`);
}

function openQueue() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("bekah-private-photo-uploads", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pending");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Queued originals stay on this device until their corresponding private record is saved.
export async function readPhotoQueue(identity: string): Promise<PendingPhoto[]> {
  const db = await openQueue();
  try {
    return await new Promise((resolve, reject) => {
      const range = IDBKeyRange.bound([identity], [identity, []]);
      const request = db.transaction("pending").objectStore("pending").getAll(range);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function clearPhotoQueueForUser(user: string) {
  const db = await openQueue();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("pending", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore("pending").delete(IDBKeyRange.bound([user + "/"], [user + "/\uffff"]));
    });
  } finally { db.close(); }
}

export async function updatePhotoQueue(identity: string, photos: readonly PendingPhoto[], discard?: string) {
  const db = await openQueue();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("pending", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      const store = transaction.objectStore("pending");
      for (const photo of photos) store.put(photo, [identity, photo.id]);
      if (discard) store.delete([identity, discard]);
    });
  } finally { db.close(); }
}

export function studioOriginal(photo: StudioPhoto) {
  return photo.path.endsWith("/original") && !photo.recipePhotoId ? photo.path.replace(/original$/, "render") : photo.path;
}

export function photoStatus(id: string, galleries: Gallery[]): "Live" | "Draft" | "Private" {
  if (galleries.some((row) => row.verifiedAt && row.live.some((entry) => entry.photoId === id))) return "Live";
  if (galleries.some((row) => [...row.draft, ...row.live].some((entry) => entry.photoId === id))) return "Draft";
  return "Private";
}

async function storePhoto(client: SupabaseClient, path: string, bytes: Blob, contentType: string) {
  const bucket = client.storage.from("baking-photos");
  const result = await bucket.upload(path, bytes, { contentType, cacheControl: "0" });
  if (!result.error) return;
  const existing = await bucket.info(path);
  if (existing.error || existing.data?.size !== bytes.size || existing.data?.contentType !== contentType) {
    throw new Error("The private photo upload stopped. Retry when you’re back online.");
  }
}

export async function uploadStudioPhoto(client: SupabaseClient, workspace: string, item: PendingPhoto, onProgress: (parts: number) => void) {
  validateStudioPhoto(item.file);
  const image = await decode(item.file);
  try {
    const rendered = await renderPrivateSource(image);
    const base = `${workspace}/product-photos/${item.id}`;
    await storePhoto(client, base + "/original", item.file, photoContentType(item.file)!);
    onProgress(1);
    await storePhoto(client, base + "/render", rendered.full, rendered.full.type);
    onProgress(2);
    await storePhoto(client, base + "/thumb", rendered.thumb, rendered.thumb.type);
    onProgress(3);
    return { action: "register" as const, id: item.id, filename: item.file.name.slice(0, 255), width: rendered.width, height: rendered.height, caption: "" };
  } finally {
    if ("close" in image) image.close();
  }
}

export function moveGalleryPhoto(entries: readonly GalleryEntry[], id: string, index: number) {
  const from = entries.findIndex((entry) => entry.photoId === id);
  if (from < 0 || index < 0 || index >= entries.length || from === index) return [...entries];
  const next = [...entries];
  const [entry] = next.splice(from, 1);
  next.splice(index, 0, entry);
  return next;
}
