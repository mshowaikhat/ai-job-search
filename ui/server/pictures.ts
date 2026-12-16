// Telegram posts' pictures. A post's picture often holds the offer's facts, and its link on Telegram's file host expires
// within hours, so the picture of a job listed and not set aside is saved under profile/pictures as soon as the check
// stored it, and the page shows it from the app's own server, never from Telegram.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxJobs, type Store } from "./db/index.ts";

// A flyer is a few hundred kilobytes; a file past this is not a post's picture.
export const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
// Telegram's file hosts, the only ones a picture is fetched from: the link comes from a third party's page.
const HOSTS = /(^|\.)(telesco\.pe|telegram-cdn\.org|telegram\.org)$/i;

// One request for a picture's bytes; a fake in tests, which must never reach a site.
export type PictureGet = (url: string) => Promise<Response>;
export const livePictureGet: PictureGet = (url) => fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });

// The file name of a job's picture: its id, hashed, since ids hold characters no file name takes.
export const pictureName = (id: string, ext: string) => `${createHash("sha256").update(id).digest("hex").slice(0, 40)}.${ext}`;

export type PicturesReport = { saved: number; failed: number; removed: number };

// Saves the waiting pictures of the jobs listed and not set aside, then removes every file no job names any more (a job
// deleted, or merged away). Each outcome is stored, so a picture is asked for once per link.
export async function savePictures(store: Store, dir: string, get: PictureGet = livePictureGet): Promise<PicturesReport> {
  const report: PicturesReport = { saved: 0, failed: 0, removed: 0 };
  const wanted = new Set(inboxJobs(store).filter((e) => !e.setAside).map((e) => e.id));
  const waiting = store.db
    .query<{ id: string; url: string }, []>("SELECT job_id AS id, url FROM job_pictures WHERE file IS NULL AND error IS NULL")
    .all()
    .filter((p) => wanted.has(p.id));
  for (const { id, url } of waiting) {
    const got = await download(url, get).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    if ("error" in got) {
      store.db.query("UPDATE job_pictures SET error = ? WHERE job_id = ?").run(got.error, id);
      report.failed++;
      continue;
    }
    mkdirSync(dir, { recursive: true });
    const file = pictureName(id, TYPES[got.type]!);
    writeFileSync(join(dir, file), got.bytes);
    store.db.query("UPDATE job_pictures SET file = ?, type = ?, error = NULL WHERE job_id = ?").run(file, got.type, id);
    report.saved++;
  }
  report.removed = sweepPictures(store, dir);
  return report;
}

async function download(url: string, get: PictureGet): Promise<{ bytes: Uint8Array; type: string } | { error: string }> {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return { error: "not an https link" };
    host = u.hostname;
  } catch {
    return { error: "not a link" };
  }
  if (!HOSTS.test(host)) return { error: `${host} is not Telegram's file host` };
  const res = await get(url);
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!TYPES[type]) return { error: `not a picture (${type || "no type"})` };
  if (Number(res.headers.get("content-length") ?? 0) > PICTURE_MAX_BYTES) return { error: "larger than 2 MB" };
  // The length a server states may be absent or wrong: the bytes are counted as they come.
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.byteLength;
    if (size > PICTURE_MAX_BYTES) return { error: "larger than 2 MB" };
    parts.push(part);
  }
  if (size === 0) return { error: "no bytes" };
  return { bytes: Buffer.concat(parts), type };
}

// Removes the files in `dir` that no job's picture names; the number removed.
export function sweepPictures(store: Store, dir: string): number {
  if (!existsSync(dir)) return 0;
  const named = new Set(store.db.query<{ file: string }, []>("SELECT file FROM job_pictures WHERE file IS NOT NULL").all().map((r) => r.file));
  let removed = 0;
  for (const file of readdirSync(dir)) {
    if (named.has(file)) continue;
    rmSync(join(dir, file), { force: true });
    removed++;
  }
  return removed;
}

// A job's saved picture, to serve, or null when it has none.
export function pictureFile(store: Store, dir: string, id: string): { bytes: Buffer; type: string } | null {
  const row = store.db.query<{ file: string; type: string }, [string]>("SELECT file, type FROM job_pictures WHERE job_id = ? AND file IS NOT NULL").get(id);
  if (!row || !existsSync(join(dir, row.file))) return null;
  return { bytes: readFileSync(join(dir, row.file)), type: row.type };
}
