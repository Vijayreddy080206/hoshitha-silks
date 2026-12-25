import "server-only";
import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { Photo } from "@/shared/catalog";
import { UserError } from "@/backend/result";

/**
 * Product photo storage and processing.
 *
 * Security & reliability guarantees:
 *  - Size cap: 12 MB per photo (checked before reading into Sharp).
 *  - Pixel/frame caps: max 40 MP, single frame (`animated: false, pages: 1, sequentialRead: true`)
 *    to defend against decompression bombs.
 *  - Single decode of untrusted input: thumbnail is generated from the sanitized WebP output.
 *  - Clean failure recovery: removes `${id}.webp` if writing `${id}-sm.webp` fails.
 *  - Strict filename allowlist on read (`^[a-f0-9-]{36}(-sm)?\.webp$`).
 *  - Storage quota + orphan cleanup helpers ready for scheduled maintenance.
 *
 * To migrate to object storage (S3 / Cloudflare R2 / Vercel Blob) for multi-instance hosting,
 * implement the `PhotoStorage` interface and swap the export.
 */

export const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 40_000_000;
const DEFAULT_QUOTA_BYTES = 500 * 1024 * 1024;
const rawQuota = Number(process.env.UPLOADS_QUOTA_BYTES);
export const MAX_STORAGE_BYTES = Number.isFinite(rawQuota) && rawQuota > 0 ? rawQuota : DEFAULT_QUOTA_BYTES;

const READABLE = ["jpeg", "png", "webp", "avif", "tiff", "heif"];
const NAME = /^[a-f0-9-]{36}(-sm)?\.webp$/;

export const uploadsDir = () =>
  process.env.UPLOADS_DIR ?? join(/*turbopackIgnore: true*/ process.cwd(), ".data", "uploads");

const sharpOptions = {
  failOn: "error" as const,
  limitInputPixels: MAX_INPUT_PIXELS,
  animated: false,
  pages: 1,
  sequentialRead: true,
};

export interface PhotoStorage {
  save(file: Blob): Promise<Photo>;
  read(name: string): Promise<Buffer | null>;
  exists(src: string): Promise<boolean>;
  remove(src: string): Promise<boolean>;
  usageBytes(): Promise<number>;
}

/** Total disk usage of stored uploads in bytes. */
export async function storageUsageBytes(): Promise<number> {
  const dir = uploadsDir();
  let files: string[];
  try {
    files = await readdir(/*turbopackIgnore: true*/ dir);
  } catch {
    return 0;
  }
  let total = 0;
  for (const name of files) {
    if (!NAME.test(name)) continue;
    try {
      const s = await stat(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ dir, name));
      total += s.size;
    } catch {}
  }
  return total;
}

export async function savePhoto(file: Blob): Promise<Photo> {
  if (!file.size) throw new UserError("That file is empty.");
  if (file.size > MAX_PHOTO_BYTES) {
    throw new UserError("That photo is over 12 MB — please choose a smaller one.");
  }

  const used = await storageUsageBytes();
  if (used + file.size > MAX_STORAGE_BYTES) {
    throw new UserError("Photo storage quota has been reached. Please contact support to expand storage.");
  }

  const input = Buffer.from(await file.arrayBuffer());

  let format: string | undefined;
  try {
    const meta = await sharp(input, sharpOptions).metadata();
    format = meta.format;
    if (meta.width && meta.height && meta.width * meta.height > MAX_INPUT_PIXELS) {
      throw new UserError("That photo's dimensions are too large. Please resize it before uploading.");
    }
  } catch (e) {
    if (e instanceof UserError) throw e;
    format = undefined;
  }
  if (!format || !READABLE.includes(format)) {
    throw new UserError("That file is not a photo we can read. Please use JPG, PNG or WebP.");
  }

  const id = randomUUID();
  const dir = uploadsDir();
  const bigPath = join(/*turbopackIgnore: true*/ dir, `${id}.webp`);
  const smallPath = join(/*turbopackIgnore: true*/ dir, `${id}-sm.webp`);

  try {
    // Decode untrusted input ONCE, sanitize to WebP, then derive thumbnail from sanitized buffer
    const big = await sharp(input, sharpOptions)
      .rotate()
      .resize({ width: 1600, height: 2000, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer({ resolveWithObject: true });

    const small = await sharp(big.data, sharpOptions)
      .resize({ width: 640, height: 800, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();

    await mkdir(/*turbopackIgnore: true*/ dir, { recursive: true });
    await writeFile(/*turbopackIgnore: true*/ bigPath, big.data);
    try {
      await writeFile(/*turbopackIgnore: true*/ smallPath, small);
    } catch (e) {
      // Clean up the large file if thumbnail write fails
      await unlink(/*turbopackIgnore: true*/ bigPath).catch(() => {});
      throw e;
    }

    return { src: `/uploads/${id}.webp`, thumb: `/uploads/${id}-sm.webp`, w: big.info.width, h: big.info.height };
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error("[photo]", e);
    throw new UserError("We could not read that photo. Please try another file (JPG or PNG).");
  }
}

/** A stored photo by its file name, or null (unknown names are refused before touching disk). */
export async function readPhoto(name: string): Promise<Buffer | null> {
  if (!NAME.test(name)) return null;
  try {
    return await readFile(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ uploadsDir(), name));
  } catch {
    return null;
  }
}

/** Verify that a stored upload path actually exists on disk (blocks dangling references). */
export async function photoExists(urlPath: string): Promise<boolean> {
  const m = urlPath.match(/^\/uploads\/([a-f0-9-]{36}(?:-sm)?\.webp)$/);
  if (!m) return false;
  try {
    await access(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ uploadsDir(), m[1]));
    return true;
  } catch {
    return false;
  }
}

/** List uploaded files not referenced by any active or soft-deleted product. */
export async function findOrphanPhotos(referencedUrls: Set<string>, minAgeMs = 24 * 60 * 60 * 1000): Promise<string[]> {
  const dir = uploadsDir();
  let files: string[];
  try {
    files = await readdir(/*turbopackIgnore: true*/ dir);
  } catch {
    return [];
  }
  const now = Date.now();
  const orphans: string[] = [];
  for (const name of files) {
    if (!NAME.test(name)) continue;
    if (referencedUrls.has(`/uploads/${name}`)) continue;
    try {
      const s = await stat(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ dir, name));
      if (now - s.mtimeMs >= minAgeMs) orphans.push(name);
    } catch {}
  }
  return orphans;
}

/** Delete orphan upload files older than `minAgeMs`. Returns removed filenames. */
export async function cleanupOrphanPhotos(referencedUrls: Set<string>, minAgeMs = 24 * 60 * 60 * 1000): Promise<string[]> {
  const orphans = await findOrphanPhotos(referencedUrls, minAgeMs);
  const removed: string[] = [];
  const dir = uploadsDir();
  for (const name of orphans) {
    try {
      await unlink(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ dir, name));
      removed.push(name);
    } catch {}
  }
  return removed;
}

/** Safely delete a stored photo (refuses anything outside the strict upload filename format). */
export async function deletePhoto(urlPath: string): Promise<boolean> {
  const m = urlPath.match(/^\/uploads\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-sm)?\.webp)$/);
  if (!m) return false;
  try {
    await unlink(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ uploadsDir(), m[1]));
    return true;
  } catch {
    return false;
  }
}

export const localPhotoStorage: PhotoStorage = {
  save: savePhoto,
  read: readPhoto,
  exists: photoExists,
  remove: deletePhoto,
  usageBytes: storageUsageBytes,
};
