// The toast that says a newer version is out. The app looks once when it opens, and at most once in 24 hours: what it
// found and when, and the release the person was already told about, are kept in profile/update_notice.json, which git
// never sees. It only looks, like "Check for updates" in Settings. The update itself is the person's AI agent's, and
// nothing here changes a file of the app.
//
// The look is one request to this project's public releases page. It carries no account, no token, no name and no
// path of this computer, and no cookie. Offline, a rate limit, a page that does not answer or answers in a shape this
// does not know all read as "nothing newer": the person sees nothing and the server logs nothing.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// One release of this edition: its tag, and the words it goes by (the release's own title).
export type Release = { tag: string; title: string };
// What the toast is for: the newer release, or nothing.
export type UpdateNotice = Release | null;

// How a release of this edition is named: ksa-v1.0.0, saudi-v1.1.2. The original project's tags (v2.2.0) are not
// this edition's versions, so they never count.
const EDITION_TAG = /^(?:ksa|saudi)-v(\d+)\.(\d+)\.(\d+)$/;
export const RELEASES_URL = "https://api.github.com/repos/mshowaikhat/ai-job-search/releases/latest";
export const LOOK_EVERY_MS = 24 * 60 * 60 * 1000;
const ANSWER_SECONDS = 8;
const GIT_SECONDS = 10;
const TITLE_CHARS = 120;

type Version = readonly [number, number, number];

export function versionOf(tag: string): Version | null {
  const m = EDITION_TAG.exec(tag);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const later = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// The two facts the bar's line rests on. Both are fakes in tests, which must never reach GitHub or a git folder.
export interface Lookup {
  // The newest public release, or null when there is none or it could not be read. Never throws.
  latest(): Promise<Release | null>;
  // The newest release tag of this edition that this copy already contains, or null when it has none.
  current(): Promise<string | null>;
}

// What the file keeps: when the app last looked, what the newest release was then, and the release the person was told about.
interface Kept {
  checkedAt: string;
  latest: Release | null;
  told: string | null;
}

function load(path: string): Kept | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { checkedAt, latest, told } = raw as Record<string, unknown>;
  if (typeof checkedAt !== "string" || !Number.isFinite(Date.parse(checkedAt))) return null;
  const rel = typeof latest === "object" && latest !== null ? (latest as Record<string, unknown>) : null;
  const release = rel && typeof rel.tag === "string" && versionOf(rel.tag) && typeof rel.title === "string" ? { tag: rel.tag, title: rel.title } : null;
  return { checkedAt, latest: release, told: typeof told === "string" ? told : null };
}

// A file that cannot be written leaves the app as it was: the line shows for this run and the look repeats next time.
function save(path: string, kept: Kept): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(kept, null, 2) + "\n");
    renameSync(tmp, path);
  } catch {
    // Nothing to tell the person: they did not ask for this.
  }
}

// A look is due when none was made, the last one is a day old, or its time is in the future (a clock set back).
const due = (kept: Kept | null, now: Date) => {
  if (kept === null) return true;
  const age = now.getTime() - Date.parse(kept.checkedAt);
  return age < 0 || age >= LOOK_EVERY_MS;
};

// The newer release to tell the person about, or null. Looks at the releases page only when a day has passed since the
// last look; a look that fails is counted as a look and keeps what was known before, so a failing network is not asked again
// and again. A release is answered once: the file then holds it as told, and only a newer release is told after it.
export async function updateNotice(path: string, lookup: Lookup, now = new Date()): Promise<UpdateNotice> {
  let kept = load(path);
  if (due(kept, now)) {
    const found = await lookup.latest().catch(() => null);
    kept = { checkedAt: now.toISOString(), latest: found ?? kept?.latest ?? null, told: kept?.told ?? null };
    save(path, kept);
  }
  const latest = kept?.latest ?? null;
  const newest = latest && versionOf(latest.tag);
  if (!kept || !latest || !newest || kept.told === latest.tag) return null;
  const have = await lookup.current().catch(() => null);
  const mine = have && versionOf(have);
  // A copy that cannot say which version it is has nothing to compare: it says nothing.
  if (!mine || later(newest, mine) <= 0) return null;
  save(path, { ...kept, told: latest.tag });
  return latest;
}

// The real lookup of the live app: the public releases page, and this folder's own tags.
export async function fetchLatest(get: typeof fetch = fetch): Promise<Release | null> {
  try {
    const res = await get(RELEASES_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "ai-job-search-update-check" },
      signal: AbortSignal.timeout(ANSWER_SECONDS * 1000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { tag_name?: unknown; name?: unknown; draft?: unknown; prerelease?: unknown };
    if (typeof body.tag_name !== "string" || versionOf(body.tag_name) === null || body.draft === true || body.prerelease === true) return null;
    const title = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, TITLE_CHARS) : body.tag_name;
    return { tag: body.tag_name, title };
  } catch {
    return null;
  }
}

export async function ownTag(root: string): Promise<string | null> {
  try {
    const proc = Bun.spawn(["git", "tag", "--merged", "HEAD"], { cwd: root, stdout: "pipe", stderr: "ignore", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    const timer = setTimeout(() => proc.kill(), GIT_SECONDS * 1000);
    try {
      const out = await new Response(proc.stdout).text();
      if ((await proc.exited) !== 0) return null;
      const tags = out.split(/\r?\n/).map((t) => t.trim()).filter((t) => versionOf(t) !== null);
      return tags.sort((a, b) => later(versionOf(b)!, versionOf(a)!))[0] ?? null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export const liveLookup = (root: string): Lookup => ({ latest: () => fetchLatest(), current: () => ownTag(root) });
