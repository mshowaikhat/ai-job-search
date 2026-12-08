// Whether a newer version is out, in one place: the toast that says so, the Updates row in Settings with its "Check for
// updates", and the dot on Settings all compare the edition's latest release with the newest edition tag this copy
// contains. The app looks once when it opens, and at most once in 24 hours; "Check for updates" looks whenever it is
// pressed. What was found and when are kept in profile/update_notice.json, which git never sees. The toast says a newer
// release once each time the app starts, until it is installed: who was told is kept by the running app (Told), not in
// the file. It only looks: the update is the person's AI agent's, and nothing here
// changes a file of the app.
//
// The branch this copy follows can be the person's own fork, which never gets the edition's releases, so it is never what
// decides. Only the release's tag is fetched, and only from a remote that is this edition, to say how far behind this
// copy is and what changed.
//
// The look is one request to this project's public releases page. It carries no account, no token, no name and no
// path of this computer, and no cookie. Offline, a rate limit, a page that does not answer or answers in a shape this
// does not know all read as "nothing newer": the person sees nothing and the server logs nothing.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// One release of this edition: its tag, and the words it goes by (the release's own title).
export type Release = { tag: string; title: string };
// What the app knows when it opens: the newer release to say once in a toast (`notice`), and the newer release this copy
// has not installed yet, for as long as that is so (`known`), which Settings shows and marks with a dot.
export type UpdateNotice = { notice: Release | null; known: Release | null };
// How far this copy is from a release: commits it lacks and up to two of them, in words.
export type Distance = { behind: number; changes: string[] };
// What "Check for updates" found. `newer` is the release, how far behind this copy is (null when no remote is this
// edition or it could not be reached), and whether this copy has local changes to tracked files. `unknown` is a check
// that could not be made: the releases page did not answer, or this copy has no edition tag to compare with.
export type UpdateCheck =
  | { state: "current" }
  | { state: "newer"; release: Release; distance: Distance | null; localChanges: boolean }
  | { state: "unknown"; why: "offline" | "no_version" };

// How a release of this edition is named: ksa-v1.0.0, saudi-v1.1.2. The original project's tags (v2.2.0) are not
// this edition's versions, so they never count.
const EDITION_TAG = /^(?:ksa|saudi)-v(\d+)\.(\d+)\.(\d+)$/;
export const RELEASES_URL = "https://api.github.com/repos/mshowaikhat/ai-job-search/releases/latest";
// A remote that is this edition, however its address is written: https, ssh or scp-like, with or without .git.
const EDITION_REMOTE = /github\.com[:/]mshowaikhat\/ai-job-search(?:\.git)?\/?$/i;
export const LOOK_EVERY_MS = 24 * 60 * 60 * 1000;
const ANSWER_SECONDS = 8;
const GIT_SECONDS = 10;
const FETCH_SECONDS = 25;
const TITLE_CHARS = 120;

type Version = readonly [number, number, number];

export function versionOf(tag: string): Version | null {
  const m = EDITION_TAG.exec(tag);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const later = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// The one comparison every answer rests on: a release is newer when this copy names its version and it is lower.
function isNewer(release: Release, have: string | null): boolean {
  const newest = versionOf(release.tag);
  const mine = have === null ? null : versionOf(have);
  return newest !== null && mine !== null && later(newest, mine) > 0;
}

// What the answers rest on. All are fakes in tests, which must never reach GitHub or a git folder.
export interface Lookup {
  // The newest public release, or null when there is none or it could not be read. Never throws.
  latest(): Promise<Release | null>;
  // The newest release tag of this edition that this copy already contains, or null when it has none.
  current(): Promise<string | null>;
  // How far this copy is from a release tag, or null when no remote is this edition or it cannot be reached.
  distance(tag: string): Promise<Distance | null>;
  // Whether a file git tracks was changed in this copy.
  localChanges(): Promise<boolean>;
}

// What the file keeps: when the app last looked, and what the newest release was then.
interface Kept {
  checkedAt: string;
  latest: Release | null;
}

// The release this run of the app has told the person about. One per start of the app: a restart tells it again.
export type Told = { tag: string | null };

function load(path: string): Kept | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { checkedAt, latest } = raw as Record<string, unknown>;
  if (typeof checkedAt !== "string" || !Number.isFinite(Date.parse(checkedAt))) return null;
  const rel = typeof latest === "object" && latest !== null ? (latest as Record<string, unknown>) : null;
  const release = rel && typeof rel.tag === "string" && versionOf(rel.tag) && typeof rel.title === "string" ? { tag: rel.tag, title: rel.title } : null;
  return { checkedAt, latest: release };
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
// and again. A release is answered once for each start of the app (`told`), and again after a restart until it is
// installed.
export async function updateNotice(path: string, lookup: Lookup, told: Told, now = new Date()): Promise<Release | null> {
  let kept = load(path);
  if (due(kept, now)) {
    const found = await lookup.latest().catch(() => null);
    kept = { checkedAt: now.toISOString(), latest: found ?? kept?.latest ?? null };
    save(path, kept);
  }
  const latest = kept?.latest ?? null;
  if (!latest || told.tag === latest.tag) return null;
  // A copy that cannot say which version it is has nothing to compare: it says nothing.
  if (!isNewer(latest, await lookup.current().catch(() => null))) return null;
  told.tag = latest.tag;
  return latest;
}

// The newer release found by the last look that this copy has not installed, without looking again.
export async function knownUpdate(path: string, lookup: Lookup): Promise<Release | null> {
  const latest = load(path)?.latest ?? null;
  return latest && isNewer(latest, await lookup.current().catch(() => null)) ? latest : null;
}

// "Check for updates": a look made now, whenever the last one was, kept as the day's look. A newer release it finds counts
// as told for this start of the app, since Settings is showing it, so the toast does not say it again until a restart.
export async function checkForUpdate(path: string, lookup: Lookup, told: Told, now = new Date()): Promise<UpdateCheck> {
  const latest = await lookup.latest().catch(() => null);
  if (!latest) return { state: "unknown", why: "offline" };
  const have = await lookup.current().catch(() => null);
  const newer = isNewer(latest, have);
  save(path, { checkedAt: now.toISOString(), latest });
  if (newer) told.tag = latest.tag;
  if (have === null || versionOf(have) === null) return { state: "unknown", why: "no_version" };
  if (!newer) return { state: "current" };
  const [distance, localChanges] = await Promise.all([lookup.distance(latest.tag).catch(() => null), lookup.localChanges().catch(() => false)]);
  return { state: "newer", release: latest, distance, localChanges };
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

// A git command in this copy's folder: its output, or null when it failed or ran out of time.
async function git(root: string, args: string[], seconds = GIT_SECONDS): Promise<string | null> {
  try {
    const proc = Bun.spawn(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    const timer = setTimeout(() => proc.kill(), seconds * 1000);
    try {
      const out = await new Response(proc.stdout).text();
      return (await proc.exited) === 0 ? out.trim() : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export async function ownTag(root: string): Promise<string | null> {
  const out = await git(root, ["tag", "--merged", "HEAD"]);
  const tags = (out ?? "").split(/\r?\n/).map((t) => t.trim()).filter((t) => versionOf(t) !== null);
  return tags.sort((a, b) => later(versionOf(b)!, versionOf(a)!))[0] ?? null;
}

// "feat(inbox): set aside a student-only posting" as a person reads it: "Set aside a student-only posting".
const plain = (subject: string) => subject.replace(/^\w+(?:\([^)]*\))?!?:\s*/, "").replace(/^./, (c) => c.toUpperCase());

// Fetches the release's tag alone into FETCH_HEAD from the first remote whose address is this edition, and compares.
// No branch, no other tag and no file of this copy changes.
export async function editionDistance(root: string, tag: string): Promise<Distance | null> {
  const urls = (await git(root, ["config", "--get-regexp", "^remote\\..*\\.url$"])) ?? "";
  const remote = urls.split(/\r?\n/).map((line) => /^remote\.(.+)\.url\s+(.+)$/.exec(line.trim())).find((m) => m && EDITION_REMOTE.test(m[2]!))?.[1];
  if (!remote) return null;
  if ((await git(root, ["fetch", "--quiet", "--no-tags", remote, `refs/tags/${tag}`], FETCH_SECONDS)) === null) return null;
  const release = await git(root, ["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"]);
  if (!release) return null;
  const behind = Number(await git(root, ["rev-list", "--count", `HEAD..${release}`]));
  if (!Number.isInteger(behind)) return null;
  const subjects = (await git(root, ["log", "--no-merges", "--format=%s", "-n", "2", `HEAD..${release}`])) ?? "";
  return { behind, changes: subjects.split(/\r?\n/).filter(Boolean).map(plain) };
}

// Tracked files only: the profile files /setup filled in are marked for git to leave alone, so they never count.
export async function localChanges(root: string): Promise<boolean> {
  return ((await git(root, ["status", "--porcelain", "--untracked-files=no"])) ?? "") !== "";
}

export const liveLookup = (root: string): Lookup => ({
  latest: () => fetchLatest(),
  current: () => ownTag(root),
  distance: (tag) => editionDistance(root, tag),
  localChanges: () => localChanges(root),
});
