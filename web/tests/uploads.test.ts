import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { cleanupOrphanPhotos, findOrphanPhotos, photoExists, savePhoto } from "@/backend/storage/photos";

describe("upload hardening & orphan cleanup", () => {
  const dirs: string[] = [];
  const prevDir = process.env.UPLOADS_DIR;

  function tempDir() {
    const d = mkdtempSync(join(tmpdir(), "hb-uploads-"));
    dirs.push(d);
    process.env.UPLOADS_DIR = d;
    return d;
  }

  afterEach(() => {
    process.env.UPLOADS_DIR = prevDir;
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it("saves valid photo and confirms photoExists accurately", async () => {
    tempDir();
    const buf = await sharp({ create: { width: 400, height: 500, channels: 3, background: { r: 20, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer();
    const saved = await savePhoto(new Blob([new Uint8Array(buf)], { type: "image/jpeg" }));
    expect(await photoExists(saved.src)).toBe(true);
    expect(await photoExists(saved.thumb)).toBe(true);
    expect(await photoExists("/uploads/00000000-0000-4000-8000-000000000000.webp")).toBe(false);
  });

  it("identifies and cleans up unreferenced orphan uploads older than minAgeMs", async () => {
    const dir = tempDir();
    const keep = "11111111-1111-4111-8111-111111111111.webp";
    const orphan = "22222222-2222-4222-8222-222222222222.webp";
    writeFileSync(join(dir, keep), "x");
    writeFileSync(join(dir, orphan), "y");
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    utimesSync(join(dir, orphan), oldTime, oldTime);

    const found = await findOrphanPhotos(new Set([`/uploads/${keep}`]));
    expect(found).toEqual([orphan]);

    const removed = await cleanupOrphanPhotos(new Set([`/uploads/${keep}`]));
    expect(removed).toEqual([orphan]);
    expect(await photoExists(`/uploads/${keep}`)).toBe(true);
    expect(await photoExists(`/uploads/${orphan}`)).toBe(false);
  });
});
