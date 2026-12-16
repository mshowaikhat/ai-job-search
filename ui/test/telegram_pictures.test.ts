// A Telegram post's picture: saved into the profile folder for a job listed and not set aside, refused when it is not
// a picture from Telegram's file host or is too large, served from the app's own server, and removed with its job.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxDetailOf, open, PICTURE_ONLY } from "../server/db/index.ts";
import { pictureFile, pictureName, PICTURE_MAX_BYTES, savePictures, type PictureGet } from "../server/pictures.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type SourceResult } from "../server/refresh.ts";
import { parseSearchOutput, TELEGRAM } from "../server/sources.ts";

const prefs = (raw: unknown): Preferences => {
  const p = parsePreferences(raw);
  if (!p.ok) throw new Error(p.errors.join("; "));
  return p.prefs;
};

const pic = (n: number) => ({ url: `https://cdn1.telesco.pe/file/sample${n}.jpg`, width: 800, height: 400 });
const row = (n: number, title: string, over: Record<string, unknown> = {}) => ({
  id: null, title, company: "Acme Trading", location: null, date: "2026-12-13", url: `https://jobs.example/${n}`, post: `https://t.me/SampleGradJobs/${n}`, missing: null, picture: pic(n), ...over,
});
const OUTPUT = {
  meta: { count: 3, page: 1, channels: [{ channel: "SampleGradJobs", status: "ok", pages: 1, messages: 3, results: 3 }] },
  results: [
    row(1, "Data Analyst - Graduate Program"),
    row(2, "Senior Sales Director"),
    row(3, "Sample Graduate Jobs, 2026-12-12", { url: "https://t.me/SampleGradJobs/3", missing: "picture" }),
  ],
};
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

async function stored(get: PictureGet, raw: unknown = { excludeTitleTerms: ["Director"] }) {
  const store = open(":memory:");
  await refreshSource(store, { name: TELEGRAM, run: async () => parseSearchOutput(TELEGRAM, JSON.stringify(OUTPUT)) as SourceResult }, prefs(raw));
  const dir = mkdtempSync(join(tmpdir(), "ksa-pictures-"));
  const report = await savePictures(store, dir, get);
  const id = (n: number) => store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE url = ?").get(n === 3 ? "https://t.me/SampleGradJobs/3" : `https://jobs.example/${n}`)!.id;
  return { store, dir, report, id, done: () => (store.db.close(), rmSync(dir, { recursive: true, force: true })) };
}

test("a listed job's picture is saved under its id and served with its shape; a set-aside job's is never fetched", async () => {
  const asked: string[] = [];
  const get: PictureGet = async (url) => (asked.push(url), new Response(JPEG, { headers: { "content-type": "image/jpeg" } }));
  const { store, dir, report, id, done } = await stored(get);
  try {
    expect(asked.sort()).toEqual([pic(1).url, pic(3).url]);
    expect(report).toEqual({ saved: 2, failed: 0, removed: 0 });
    expect(readdirSync(dir).sort()).toEqual([pictureName(id(1), "jpg"), pictureName(id(3), "jpg")].sort());
    expect(inboxDetailOf(store, id(1))).toMatchObject({ picture: { width: 800, height: 400 }, pictureOnly: false });
    expect(inboxDetailOf(store, id(3))).toMatchObject({ picture: { width: 800, height: 400 }, pictureOnly: true });
    expect(pictureFile(store, dir, id(1))).toEqual({ bytes: Buffer.from(JPEG), type: "image/jpeg" });
    expect(pictureFile(store, dir, id(2))).toBeNull();
    // Asked once per link: a second run fetches nothing.
    await savePictures(store, dir, get);
    expect(asked.length).toBe(2);
    expect(store.db.query<{ error: string | null }, [string]>("SELECT error FROM job_enrich WHERE job_id = ?").get(id(3))?.error).toBe(PICTURE_ONLY);
  } finally {
    done();
  }
});

test("only a picture from Telegram's file host, of an image type and at most 2 MB, is saved", async () => {
  const answers: Record<string, () => Response> = {
    [pic(1).url]: () => new Response("<html></html>", { headers: { "content-type": "text/html" } }),
    [pic(3).url]: () => new Response(new Uint8Array(PICTURE_MAX_BYTES + 1), { headers: { "content-type": "image/png" } }),
  };
  const { store, dir, report, id, done } = await stored(async (url) => answers[url]!());
  try {
    expect(report).toMatchObject({ saved: 0, failed: 2 });
    const error = (n: number) => store.db.query<{ error: string }, [string]>("SELECT error FROM job_pictures WHERE job_id = ?").get(id(n))!.error;
    expect(error(1)).toBe("not a picture (text/html)");
    expect(error(3)).toBe("larger than 2 MB");
    expect(readdirSync(dir)).toEqual([]);
    expect(inboxDetailOf(store, id(1))!.picture).toBeNull();
  } finally {
    done();
  }
});

test("a link to another host is refused with no request", async () => {
  const asked: string[] = [];
  const store = open(":memory:");
  const output = { ...OUTPUT, results: [row(1, "Data Analyst", { picture: { url: "https://127.0.0.1/x.jpg", width: 10, height: 10 } })] };
  await refreshSource(store, { name: TELEGRAM, run: async () => parseSearchOutput(TELEGRAM, JSON.stringify(output)) as SourceResult }, prefs({}));
  const dir = mkdtempSync(join(tmpdir(), "ksa-pictures-"));
  expect(await savePictures(store, dir, async (url) => (asked.push(url), new Response(JPEG)))).toMatchObject({ failed: 1 });
  expect(asked).toEqual([]);
  store.db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a deleted job's picture is removed from the folder", async () => {
  const { store, dir, id, done } = await stored(async () => new Response(JPEG, { headers: { "content-type": "image/jpeg" } }));
  try {
    const file = join(dir, pictureName(id(1), "jpg"));
    expect(existsSync(file)).toBe(true);
    store.db.query("DELETE FROM jobs WHERE id = ?").run(id(1));
    expect((await savePictures(store, dir, async () => new Response(JPEG))).removed).toBe(1);
    expect(existsSync(file)).toBe(false);
  } finally {
    done();
  }
});
