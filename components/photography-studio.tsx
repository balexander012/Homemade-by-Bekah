"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Camera, Check, GripVertical, ImagePlus, Images, RotateCw } from "lucide-react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bakeryRequest } from "@/lib/bakery-client";
import { decode, defaultCrop, drawCard, photoAccept, rotated, usePhotos, type Crop, type RecipePhoto } from "@/lib/recipe-photos";
import { maxGalleryPhotos, moveGalleryPhoto, photoFrames, photoStatus, readPhotoQueue, studioOriginal, studioPhotoEndpoint, updatePhotoQueue,
  uploadStudioPhoto, validateStudioPhoto, type GalleryEntry, type PendingPhoto, type StudioAction, type StudioPhoto, type StudioProduct, type StudioRecords } from "@/lib/product-photo-browser";
import { storefrontProductImage } from "@/lib/storefront-product-images";
import { Button, Field, message } from "./ui";
import { PhotoImg } from "./recipe-photos";
import style from "./photography-studio.module.css";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
type ImageSource = ImageBitmap | HTMLImageElement;
type GalleryDraft = { revision: number; entries: GalleryEntry[] };

function GalleryDialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  return <dialog ref={dialog} className={style.dialog} aria-labelledby="studio-dialog-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <header className={style.toolbar}><h2 id="studio-dialog-title">{title}</h2>
      <Button tone="ghost" onClick={close}>Close</Button></header>
    {children}
  </dialog>;
}

function StudioThumbnail({ client, photo }: { client: SupabaseClient; photo: StudioPhoto }) {
  const node = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState("");
  const path = photo.thumbPath ?? photo.path;
  useEffect(() => {
    const target = node.current;
    if (!target) return;
    let active = true;
    let localUrl: string | undefined;
    setSrc("");
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void client.storage.from("baking-photos").download(path).then(({ data }) => {
        if (active && data) {
          localUrl = URL.createObjectURL(data);
          setSrc(localUrl);
        }
      }).catch(() => {});
    }, { rootMargin: "160px" });
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [client, path]);
  return <span ref={node} className={style.thumbnail}>
    {src ? <img src={src} alt="" decoding="async" /> : <Images aria-hidden="true" />}
  </span>;
}

function QueuedThumbnail({ file }: { file: File }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    const localUrl = URL.createObjectURL(file);
    setSrc(localUrl);
    return () => URL.revokeObjectURL(localUrl);
  }, [file]);
  return <span className={style.thumbnail}>{src && <img src={src} alt="" decoding="async" />}</span>;
}

function CropPreview({ client, photo, crop, controls, product }: {
  client: SupabaseClient; photo: StudioPhoto; crop: Crop; controls?: (value: Crop) => void; product?: StudioProduct;
}) {
  const [source, setSource] = useState<ImageSource>();
  const [failed, setFailed] = useState(false);
  const featured = useRef<HTMLCanvasElement>(null);
  const menu = useRef<HTMLCanvasElement>(null);
  const turned = useRef<HTMLCanvasElement | undefined>(undefined);
  const path = studioOriginal(photo);

  useEffect(() => {
    let active = true;
    let image: ImageSource;
    setSource(undefined);
    setFailed(false);
    void client.storage.from("baking-photos").download(path).then(async ({ data, error }) => {
      if (error || !data) throw Error();
      image = await decode(data);
      if (active) setSource(image);
      else if ("close" in image) image.close();
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      if (image && "close" in image) image.close();
    };
  }, [client, path]);

  useEffect(() => { turned.current = source ? rotated(source, crop.rotation) : undefined; }, [source, crop.rotation]);
  useEffect(() => {
    const image = turned.current;
    if (!image) return;
    for (const [target, ratio, width] of [[featured, photoFrames.featured, 480], [menu, photoFrames.menu, 240]] as const) {
      const canvas = target.current;
      if (!canvas) continue;
      const scaled = drawCard(image, crop, width, ratio);
      canvas.width = scaled.width;
      canvas.height = scaled.height;
      canvas.getContext("2d")?.drawImage(scaled, 0, 0);
    }
  }, [source, crop]);

  return <div className={style.previewStack}>
    {failed && <p role="alert">This photo could not be previewed.</p>}
    {!source && !failed && <p role="status">Loading photo…</p>}
    {source && <div className={style.cropFrames}>
      <figure><figcaption>Featured and gallery · 4:5</figcaption><canvas ref={featured} role="img" aria-label="Featured and gallery crop preview" /></figure>
      <figure><figcaption>Menu thumbnail · 1:1</figcaption>
        {product ? <article className={style.menuMock}>
          <canvas ref={menu} role="img" aria-label="Menu thumbnail crop preview" />
          <strong>{product.label}</strong>
          {product.description && <p>{product.description}</p>}
          {product.priceCents != null && <p className={style.price}>{currency.format(product.priceCents / 100)}</p>}
        </article> : <canvas ref={menu} role="img" aria-label="Menu thumbnail crop preview" />}
      </figure>
    </div>}
    {source && controls && <div className={style.cropControls}>
      <Field label="Horizontal framing"><input type="range" min="0" max="1" step="0.01" value={crop.x}
        onChange={(event) => controls({ ...crop, x: Number(event.currentTarget.value) })} /></Field>
      <Field label="Vertical framing"><input type="range" min="0" max="1" step="0.01" value={crop.y}
        onChange={(event) => controls({ ...crop, y: Number(event.currentTarget.value) })} /></Field>
      <Field label="Zoom"><input type="range" min="1" max="4" step="0.05" value={crop.zoom}
        onChange={(event) => controls({ ...crop, zoom: Number(event.currentTarget.value) })} /></Field>
      <Button tone="secondary" onClick={() => controls({ ...crop, rotation: ((crop.rotation + 90) % 360) as Crop["rotation"] })}>
        <RotateCw aria-hidden="true" /> Rotate
      </Button>
    </div>}
  </div>;
}

function PublicationStatus({ state }: { state: "Private" | "Draft" | "Live" }) {
  return <span className={style.status} data-state={state}><span aria-hidden="true" />{state}</span>;
}

function WebsitePhotoPreview({ client, product, entries, photos, close }: {
  client: SupabaseClient; product: StudioProduct; entries: GalleryEntry[]; photos: Map<string, StudioPhoto>; close: () => void;
}) {
  const [position, setPosition] = useState(0);
  const entry = entries[position];
  const photo = entry && photos.get(entry.photoId);
  return <GalleryDialog title="Website preview" close={close}>
    <p><strong>{product.label}</strong></p>
    {photo ? <CropPreview key={photo.id} client={client} photo={photo} crop={entry.crop} product={product} /> :
      <p>The storefront’s existing photo will be used.</p>}
    {entries.length > 1 && <div className={style.toolbar} aria-label="Preview gallery order">
      {entries.map((item, index) => <Button key={item.photoId} tone="secondary" aria-pressed={index === position}
        onClick={() => setPosition(index)}>{index === 0 ? "1 · Cover" : String(index + 1)}</Button>)}
    </div>}
  </GalleryDialog>;
}

export function PhotographyStudio({ client, workspace, online }: {
  client: SupabaseClient | null; workspace: string; online: boolean;
}) {
  const recipeStore = usePhotos();
  const [records, setRecords] = useState<StudioRecords>();
  const [identity, setIdentity] = useState("");
  const [queue, setQueue] = useState<PendingPhoto[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [productId, setProductId] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<string, GalleryDraft>>({});
  const [editing, setEditing] = useState<string>();
  const [opened, setOpened] = useState<StudioPhoto | RecipePhoto>();
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [replace, setReplace] = useState<string>();
  const [preview, setPreview] = useState(false);
  const galleryHold = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancelGalleryHold() {
    if (galleryHold.current !== null) clearTimeout(galleryHold.current);
    galleryHold.current = null;
  }
  const [removePhoto, setRemovePhoto] = useState<string>();
  const [confirm, setConfirm] = useState<StudioAction>();
  const [visibleCount, setVisibleCount] = useState(18);
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const transfer = useRef(false);
  const reuseIds = useRef(new Map<string, string>());
  const drag = useRef<{ id: string; start: number; moved: boolean } | undefined>(undefined);

  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    void bakeryRequest<StudioRecords>(client, workspace, studioPhotoEndpoint, undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setRecords(result);
        const defaultProduct = new URLSearchParams(window.location.search).get("product");
        if (defaultProduct && result.products.some((item) => item.id === defaultProduct)) setProductId(defaultProduct);
      }).catch(() => { if (!controller.signal.aborted) setProblem("Website photos are unavailable. Your recipe and batch photos are still here."); });
    void client.auth.getSession().then(async ({ data }) => {
      if (!data.session || controller.signal.aborted) return;
      const key = data.session.user.id + "/" + workspace;
      setIdentity(key);
      const pending = await readPhotoQueue(key);
      if (!controller.signal.aborted) setQueue((current) => [...new Map([...pending, ...current].map((item) => [item.id, item])).values()]);
    }).catch(() => { if (!controller.signal.aborted) setNotice("Uploads can be retried while this page is open."); });
    return () => controller.abort();
  }, [client, workspace]);

  if (!client) return null;
  const canUpload = Boolean(records?.enabled);
  const product = records?.products.find((item) => item.id === productId);
  const gallery = records?.galleries.find((item) => item.productId === productId);
  const activeDraft = drafts[productId];
  const entries = activeDraft?.entries ?? gallery?.draft ?? [];
  const revision = activeDraft?.revision ?? gallery?.revision ?? 0;
  const availablePositions = Math.max(0, maxGalleryPhotos - entries.length);
  const photos = new Map(records?.photos.map((photo) => [photo.id, photo]));
  const recipeIds = new Set(records?.photos.flatMap((photo) => photo.recipePhotoId ?? []));
  const originalRecipes = recipeStore?.photos.filter((photo) => !recipeIds.has(photo.id)) ?? [];
  const library = [...photos.values(), ...originalRecipes];
  const uploadReady = canUpload && online && !busy && !progress;
  const matchingProducts = records?.products.filter(({ label, description }) =>
    [label, description].some((text) => text?.toLowerCase().includes(productQuery.trim().toLowerCase()))) ?? [];
  const selectProduct = (id: string) => { setProductId(id); setEditing(undefined); setChoosing(false); setSelected([]); };
  const selectedEntry = entries.find((entry) => entry.photoId === editing);
  const editingPhoto = selectedEntry && photos.get(selectedEntry.photoId);

  function update(entries: GalleryEntry[]) {
    if (busy) return;
    setDrafts((previous) => ({ ...previous, [productId]: { revision, entries } }));
  }
  function discardDraft() {
    setDrafts((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== productId)));
  }
  function beginChoosing(replaceId?: string) {
    if (!replaceId && !availablePositions) return;
    setReplace(replaceId);
    setSelected([]);
    setChoosing(true);
  }
  async function enqueue(files: FileList | null) {
    if (!files?.length) return;
    const items: PendingPhoto[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      try { validateStudioPhoto(file); items.push({ id: crypto.randomUUID(), file }); }
      catch (error) { errors.push(message(error)); }
    }
    setProblem(errors.join(" "));
    if (!items.length) return;
    setQueue((current) => [...current, ...items]);
    if (identity) {
      try { await updatePhotoQueue(identity, items); }
      catch { setNotice("Uploads can be retried while this page is open."); }
    }
  }
  async function removeQueued(id: string) {
    setQueue((items) => items.filter((item) => item.id !== id));
    if (identity) {
      try { await updatePhotoQueue(identity, [], id); }
      catch { setNotice("This photo may reappear if the page is reloaded."); }
    }
  }
  async function upload() {
    if (!client || !uploadReady || transfer.current || !queue.length) return;
    transfer.current = true;
    const total = queue.length;
    setProgress({ done: 0, total: total * 4 });
    setProblem("");
    let done = 0;
    try {
      for (const item of queue) {
        const action = await uploadStudioPhoto(client, workspace, item, (parts) => setProgress({ done: done * 4 + parts, total: total * 4 }));
        const result = await bakeryRequest<StudioRecords>(client, workspace, studioPhotoEndpoint, action);
        setRecords(result);
        await removeQueued(item.id);
        done += 1;
        setProgress({ done: done * 4, total: total * 4 });
      }
      setNotice(done === 1 ? "Photo saved privately." : `${done} photos saved privately.`);
      if (product && availablePositions) {
        beginChoosing();
        setSelected(queue.slice(0, availablePositions).map(({ id }) => id));
      }
    } catch (error) { setProblem(message(error)); }
    finally {
      transfer.current = false;
      setProgress(undefined);
    }
  }
  async function submit(action: StudioAction) {
    if (transfer.current || !client) return;
    transfer.current = true;
    setBusy(true);
    setProblem("");
    setNotice("");
    try {
      const result = await bakeryRequest<StudioRecords>(client, workspace, studioPhotoEndpoint, action);
      setRecords(result);
      if (action.action === "save" || action.action === "restore" || action.action === "publish") discardDraft();
      if (action.action === "save") setNotice("Gallery saved privately.");
      if (action.action === "publish" || action.action === "verify" || action.action === "restore") {
        const changed = result.galleries.find((row) => row.productId === productId);
        setNotice(changed?.verifiedAt ? "Website gallery verified." : "Website confirmation pending.");
      }
    } catch (error) { setProblem(message(error)); }
    finally { transfer.current = false; setBusy(false); }
  }
  async function addSelected() {
    if (!client || transfer.current || !product || !selected.length || (!replace && selected.length > availablePositions)) return;
    transfer.current = true;
    setBusy(true);
    setProblem("");
    try {
      const updated: GalleryEntry[] = [];
      for (const id of selected) {
        let photo = photos.get(id) ?? records?.photos.find((item) => item.recipePhotoId === id);
        if (!photo) {
          const recipe = originalRecipes.find((item) => item.id === id);
          if (!recipe) continue;
          const idempotencyKey = reuseIds.current.get(recipe.id) ?? crypto.randomUUID();
          reuseIds.current.set(recipe.id, idempotencyKey);
          const reused = await bakeryRequest<StudioRecords>(client, workspace, studioPhotoEndpoint,
            { action: "reuse", id: idempotencyKey, recipePhotoId: recipe.id });
          setRecords(reused);
          photo = reused.photos.find((item) => item.recipePhotoId === recipe.id);
        }
        if (photo) updated.push({ photoId: photo.id, alt: (photo.caption.trim() || product.label).slice(0, 200), crop: defaultCrop });
      }
      if (replace && updated[0]) {
        update(entries.flatMap((entry) => entry.photoId === replace ? [updated[0]] : entry.photoId === updated[0].photoId ? [] : [entry]));
        setEditing(updated[0].photoId);
      } else if (updated.length) {
        update([...entries, ...updated.filter(({ photoId }) => !entries.some((entry) => entry.photoId === photoId))]);
        setEditing(updated[0].photoId);
      }
      setChoosing(false);
      setSelected([]);
      setReplace(undefined);
    } catch (error) { setProblem(message(error)); }
    finally { transfer.current = false; setBusy(false); }
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    drag.current = undefined;
    if (!current?.moved) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-gallery-photo]");
    const position = entries.findIndex((item) => item.photoId === target?.dataset.galleryPhoto);
    if (position >= 0) update(moveGalleryPhoto(entries, current.id, position));
  }

  return <section className={style.studio} aria-label="Photography library">
    <div className={style.toolbar + " nb-photo-capture"}>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden
        onChange={(event) => { void enqueue(event.currentTarget.files); event.currentTarget.value = ""; }} />
      <input ref={picker} type="file" accept={photoAccept} multiple hidden
        onChange={(event) => { void enqueue(event.currentTarget.files); event.currentTarget.value = ""; }} />
      <Button tone={queue.length || activeDraft || product && records?.canPublish && (entries.length || gallery?.liveRevision) ? "secondary" : "primary"} disabled={!canUpload || busy || Boolean(progress)} onClick={() => camera.current?.click()}>
        <Camera aria-hidden="true" /> Take photo
      </Button>
      <Button tone="secondary" disabled={!canUpload || busy || Boolean(progress)} onClick={() => picker.current?.click()}>
        <ImagePlus aria-hidden="true" /> Choose photos
      </Button>
    </div>
    {problem && (!product || queue.length > 0) && <p className="notice error" role="alert">{problem}</p>}
    {notice && (!product || queue.length > 0) && <p className="muted" role="status">{notice}</p>}
    {queue.length > 0 && <section className={style.queue} aria-label="Photos selected for private upload">
      <div className={style.filmstrip}>
        {queue.map((item) => <div key={item.id} className={style.pending}>
          <QueuedThumbnail file={item.file} /><span className={style.filename}>{item.file.name}</span>
          <Button tone="ghost" disabled={Boolean(progress)} aria-label={"Remove " + item.file.name} onClick={() => void removeQueued(item.id)}>Remove</Button>
        </div>)}
      </div>
      {progress ? <label className={style.progress}>Saving photos privately <progress value={progress.done} max={progress.total} /></label> :
        <Button disabled={!uploadReady} onClick={() => void upload()}>{problem ? "Retry private upload" : "Save to library"}</Button>}
    </section>}
    {!canUpload && records && <p className="muted">Website photo publishing is awaiting setup.</p>}
    {!online && queue.length > 0 && <p className="muted">Reconnect to save the selected photos.</p>}
    {canUpload && product && <div className={style.toolbar}>
      <Button tone="ghost" onClick={() => selectProduct("")}>Back to galleries</Button>
      <Field label="Website product"><select value={productId} disabled={busy || Boolean(progress)}
        onChange={(event) => selectProduct(event.currentTarget.value)}>
        {records?.products.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></Field>
    </div>}
    {canUpload && !product && !choosing && <div className="nb-photo-galleries">
      {records && records.products.length > 4 && <Field label="Find a website product">
        <input type="search" value={productQuery} onChange={(event) => setProductQuery(event.target.value)} />
      </Field>}
      {!matchingProducts.length && <p className="muted">No product galleries to show.</p>}
      {matchingProducts.map((candidate) => {
        const record = records?.galleries.find(({ productId: linked }) => linked === candidate.id);
        const local = drafts[candidate.id];
        const photosInGallery = local?.entries ?? record?.draft ?? record?.live ?? [];
        const changed = Boolean(local || record && JSON.stringify(record.draft) !== JSON.stringify(record.live));
        return <section key={candidate.id} className="nb-photo-gallery">
          <header className="line"><h2>{candidate.label}</h2><PublicationStatus state={changed ? "Draft" :
            record?.verifiedAt && record?.liveRevision ? "Live" : "Private"}/></header>
          <div className="nb-photo-tiles">
            {photosInGallery.map((entry,index) => {
              const photo = photos.get(entry.photoId);
              function openPhoto() { selectProduct(candidate.id); setEditing(entry.photoId); }
              return <button className="nb-photo-tile hb-tap" type="button" key={entry.photoId}
                aria-label={`${candidate.label}, photo ${index + 1}`} onClick={openPhoto}
                onContextMenu={(event) => { event.preventDefault(); openPhoto(); }}
                onPointerDown={(event) => { if (event.pointerType === "touch") galleryHold.current = setTimeout(openPhoto,460); }}
                onPointerUp={cancelGalleryHold} onPointerCancel={cancelGalleryHold} onPointerLeave={cancelGalleryHold}>
                {photo && <StudioThumbnail client={client} photo={photo} />}
                <span className="nb-photo-index">{index + 1}</span>
                <span className="nb-photo-label">{index === 0 ? "Cover" : entry.alt || "Gallery photo"}</span>
              </button>;
            })}
            <button className="nb-photo-tile nb-photo-add hb-tap" type="button" onClick={() => selectProduct(candidate.id)}
              aria-label={`Add photo to ${candidate.label}`}><ImagePlus size={18} aria-hidden="true"/> Add photo</button>
          </div>
        </section>;
      })}
    </div>}
    {choosing && <div className={style.toolbar}>
      <strong>{replace ? "Choose a replacement" : `Choose up to ${availablePositions} photos`}</strong>
      <Button tone="secondary" disabled={busy || !online || !selected.length} onClick={() => void addSelected()}>
        {replace ? "Replace photo" : `Add ${selected.length || ""} photos`.replace("  ", " ")}
      </Button>
      <Button tone="ghost" onClick={() => { setChoosing(false); setSelected([]); setReplace(undefined); }}>Cancel</Button>
    </div>}
    {library.length > 0 && <ul className={style.grid} aria-label="Private photo thumbnails">
      {library.slice(0, visibleCount).map((photo, index) => {
        const isStudio = "thumbPath" in photo;
        const label = photo.caption || `${isStudio ? "Product photo" : "Recipe photo"} ${index + 1}`;
        const picked = selected.includes(photo.id);
        const assigned = entries.some((entry) => entry.photoId === photo.id || photos.get(entry.photoId)?.recipePhotoId === photo.id);
        return <li key={photo.id}>
          <button type="button" className={style.tile} aria-label={label} aria-pressed={choosing ? picked : undefined}
            disabled={busy || choosing && (assigned || !picked && !replace && selected.length >= availablePositions)} onClick={() => {
              if (!choosing) { setOpened(photo); return; }
              setSelected(picked ? selected.filter((id) => id !== photo.id) : replace ? [photo.id] : [...selected, photo.id]);
            }}>
            {isStudio ? <StudioThumbnail client={client} photo={photo} /> :
              <span className={style.thumbnail}><PhotoImg photo={photo} variant="thumb" alt="" /></span>}
            <span className={style.tileMeta}>
              <PublicationStatus state={isStudio ? photoStatus(photo.id, records?.galleries ?? []) : "Private"} />
              {picked && <Check aria-hidden="true" />}
            </span>
          </button>
        </li>;
      })}
    </ul>}
    {visibleCount < library.length && <Button tone="secondary" onClick={() => setVisibleCount((old) => old + 18)}>Show more photos</Button>}
    {product && <section className={style.gallery} aria-label="Website gallery">
      <header className={style.toolbar}><h2>{product.label}</h2>
        <PublicationStatus state={gallery?.liveRevision && gallery.verifiedAt && !drafts[product.id] ? "Live" : entries.length ? "Draft" : "Private"} />
      </header>
      {problem && !queue.length && <p className="notice error" role="alert">{problem}</p>}
      {notice && !queue.length && <p className="muted" role="status">{notice}</p>}
      {choosing && !library.length && <p className="muted">Take or choose a photo to add to this gallery.</p>}
      {!choosing && <Button tone="secondary" disabled={!availablePositions} onClick={() => beginChoosing()}>Add photos to gallery</Button>}
      {entries.length > 0 && <ol className={style.filmstrip} aria-label="Website gallery order">
        {entries.map((entry, index) => {
          const photo = photos.get(entry.photoId);
          return <li className={style.filmItem} key={entry.photoId} data-gallery-photo={entry.photoId}>
            <button type="button" className={style.tile} aria-pressed={editing === entry.photoId} onClick={() => setEditing(entry.photoId)}
              onContextMenu={(event) => { event.preventDefault(); setEditing(entry.photoId); }}
              onPointerDown={(event) => {
                if (event.pointerType === "touch") galleryHold.current = setTimeout(() => setEditing(entry.photoId), 460);
              }}
              onPointerUp={cancelGalleryHold} onPointerCancel={cancelGalleryHold} onPointerLeave={cancelGalleryHold}>
              {photo && <StudioThumbnail client={client} photo={photo} />}
              <span>{index + 1}{index === 0 ? " · Cover" : ""}</span>
            </button>
            <div className={style.filmActions}>
              <button type="button" className={style.handle} aria-label={`Drag photo ${index + 1}. Use the arrow buttons to reorder with a keyboard.`}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  drag.current = { id: entry.photoId, start: event.clientX, moved: false };
                  event.currentTarget.setPointerCapture(event.pointerId);
                }} onPointerMove={(event) => { if (drag.current && Math.abs(event.clientX - drag.current.start) > 8) drag.current.moved = true; }}
                onPointerUp={endDrag} onPointerCancel={() => { drag.current = undefined; }}>
                <GripVertical aria-hidden="true" />
              </button>
              <Button tone="ghost" disabled={index === 0} aria-label={`Move photo ${index + 1} up`}
                onClick={() => update(moveGalleryPhoto(entries, entry.photoId, index - 1))}><ArrowUp aria-hidden="true" /></Button>
              <Button tone="ghost" disabled={index === entries.length - 1} aria-label={`Move photo ${index + 1} down`}
                onClick={() => update(moveGalleryPhoto(entries, entry.photoId, index + 1))}><ArrowDown aria-hidden="true" /></Button>
            </div>
          </li>;
        })}
      </ol>}
      {editingPhoto && selectedEntry && <section className={style.editor} aria-label="Gallery photo settings">
        <CropPreview key={editingPhoto.id} client={client} photo={editingPhoto} crop={selectedEntry.crop}
          controls={(crop) => update(entries.map((entry) => entry.photoId === editing ? { ...entry, crop } : entry))} />
        <Field label="Photo description for customers using a screen reader"><input value={selectedEntry.alt} maxLength={200}
          onChange={(event) => update(entries.map((entry) => entry.photoId === editing ? { ...entry, alt: event.target.value } : entry))} /></Field>
        <div className={style.toolbar}>
          {entries[0]?.photoId !== editing && <Button tone="secondary" onClick={() => update(moveGalleryPhoto(entries, editingPhoto.id, 0))}>Set as cover</Button>}
          <Button tone="secondary" onClick={() => beginChoosing(editingPhoto.id)}>Choose replacement</Button>
          <Button tone="ghost" onClick={() => setRemovePhoto(editing)}>Hide from website</Button>
        </div>
      </section>}
      <div className={style.toolbar}>
        <Button tone={activeDraft ? "primary" : "secondary"} disabled={busy || !online || !activeDraft || entries.some((entry) => !entry.alt.trim())}
          onClick={() => void submit({ action: "save", productId, revision, entries })}>Save</Button>
        <Button tone="secondary" onClick={() => setPreview(true)}>Website preview</Button>
        <Button tone={!activeDraft && records?.canPublish ? "primary" : "secondary"}
          disabled={busy || !online || Boolean(activeDraft) || !records?.canPublish || (!entries.length && !gallery?.liveRevision)}
          onClick={() => setConfirm({ action: "publish", productId, revision })}>Publish</Button>
        {gallery?.liveRevision && !gallery.verifiedAt && <Button tone="secondary" disabled={busy || !online}
          onClick={() => void submit({ action: "verify", productId, revision: gallery.revision })}>Check website</Button>}
        {gallery?.verifiedAt && <a href={`${records?.storefrontUrl ?? "https://madebybekah.com/"}#product-${encodeURIComponent(productId)}`} target="_blank" rel="noreferrer">View live gallery</a>}
      </div>
      {activeDraft && <Button tone="ghost" onClick={discardDraft}>Discard unsaved edits</Button>}
      {!records?.canPublish && <p className="muted">Drafts can be saved privately. Website publishing is awaiting setup.</p>}
      {Boolean(gallery?.history.length) && <details><summary>Publication history</summary><ul className={style.history}>{gallery?.history.map((entry) => <li key={entry.id}>
        <time dateTime={entry.publishedAt}>{new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" }).format(new Date(entry.publishedAt))}</time>
        <Button tone="secondary" disabled={busy || !online || Boolean(activeDraft) || !records?.canPublish}
          onClick={() => setConfirm({ action: "restore", productId, revision, publicationId: entry.id })}>Restore gallery</Button>
      </li>)}</ul></details>}
    </section>}
    {opened && <GalleryDialog title={opened.caption || "Private photo"} close={() => setOpened(undefined)}>
      {"thumbPath" in opened ? <CropPreview client={client} photo={opened} crop={defaultCrop} /> : <PhotoImg photo={opened} variant="full" alt={opened.caption || "Recipe photo"} />}
    </GalleryDialog>}
    {preview && product && <WebsitePhotoPreview client={client} product={product} entries={entries} photos={photos} close={() => setPreview(false)} />}
    {removePhoto && <GalleryDialog title="Remove this photo from the gallery?" close={() => setRemovePhoto(undefined)}>
      <p>The original stays in the private photo library. Publish the new gallery when you’re ready.</p>
      <Button onClick={() => {
        update(entries.filter((entry) => entry.photoId !== removePhoto));
        setRemovePhoto(undefined);
        setEditing(undefined);
      }}>Remove from gallery</Button>
    </GalleryDialog>}
    {confirm && product && <GalleryDialog title={confirm.action === "restore" ? "Restore this public gallery?" : "Publish photos to the website?"}
      close={() => setConfirm(undefined)}>
      <p>{confirm.action === "restore" ? `The selected gallery will go live again for ${product.label}.` : entries.length
        ? `${entries.length} photos will replace the public gallery for ${product.label}.` : `${product.label} will return to the website’s existing photo.`}</p>
      <Button onClick={() => { setConfirm(undefined); void submit(confirm); }}>
        {confirm.action === "restore" ? "Restore on madebybekah.com" : "Publish to madebybekah.com"}
      </Button>
    </GalleryDialog>}
  </section>;
}
