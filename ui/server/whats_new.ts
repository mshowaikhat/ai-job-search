// "What's new" after an update: which new features are worth asking this user about, given their own settings.
//
// ui/scripts/whats_new.json lists the entries (one per feature, each tied to the release that brought it) and one line
// per release. This file reads it, reads what the user already saw and answered (profile/whats_new.json, private), and
// picks the questions. It changes nothing but that state file. The agent asks the questions and runs each `apply` on a yes.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { companyMatcher, loadCompanies, type Company } from "./companies.ts";
import { getCompanySource, open as openStore, syncVerdicts, type Store } from "./db/index.ts";
import { companyHealth } from "./health.ts";
import { atRest, recheckOf } from "./recheck.ts";
import { loadPreferences, parsePreferences, type Preferences } from "./prefs.ts";
import { readMarker, markerPath } from "./setup_marker.ts";
import { loadSkipped } from "./skipped.ts";
import type { Workspace } from "./workspace.ts";

export const MANIFEST_PATH = join(import.meta.dir, "..", "scripts", "whats_new.json");
// The most questions one update asks. The rest are counted, and `--all` lists them.
export const CAP = 5;
export const ANSWERS = ["yes", "later", "never"] as const;
export type Answer = (typeof ANSWERS)[number];

export type Text = { en: string; ar: string };

// A named condition on the user's current settings and data. Never code: the names below are the whole set.
export type Condition =
  // LinkedIn is on, the user follows companies, and searching LinkedIn for them is off.
  | { is: "linkedin_on_followed_off" }
  // LinkedIn is on and setup left a company out because it found no careers page (and the user does not follow it now).
  | { is: "no_careers_page_linkedin_on" }
  // At least one followed company's last read was blocked or failed.
  | { is: "followed_read_errors" }
  // A followed company's careers page checks for a real browser, and the Browser window setting is still "stay in the
  // background": the page cannot be read until a window may open.
  | { is: "needs_window_headless" }
  // At least one register-interest task (a form or a mailbox of a followed company) is still to do.
  | { is: "interest_tasks_waiting" }
  // An earlier version hid or lost jobs of theirs, and they have not answered the app's card about it (recheck.ts).
  | { is: "recheck_waiting" }
  // The preference `key` (a dotted path such as "tamheer" or "linkedin.followedCompanies") is not in preferences.json.
  | { is: "pref_unset"; key: string };

export interface Entry {
  id: string;
  // The release that brought the feature, "1.2.0".
  version: string;
  ask: Text;
  when: Condition;
  // What the agent runs on a yes, in words and commands, such as "/setup --section companies".
  apply: string;
  // Older entry ids this one supersedes: when this one applies, they are not asked.
  replaces: string[];
  // Lower is asked first.
  rank: number;
  // A placeholder the coordinator has not filled in yet. A draft is never asked and never listed.
  draft: boolean;
}

export interface Release {
  version: string;
  summary: Text;
  draft: boolean;
}

export interface Manifest {
  // The release this copy of the file belongs to: the newest version an entry may carry.
  current: string;
  // The page of one release, with {version} replaced.
  releaseUrl: string;
  releases: Release[];
  entries: Entry[];
}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const VERSION = /^\d+\.\d+\.\d+$/;
export const isVersion = (v: unknown): v is string => typeof v === "string" && VERSION.test(v);

// Negative, zero or positive as `a` is older than, the same as or newer than `b`.
export function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

const CONDITION_NAMES = ["linkedin_on_followed_off", "no_careers_page_linkedin_on", "followed_read_errors", "needs_window_headless", "interest_tasks_waiting", "recheck_waiting", "pref_unset"] as const;

function text(v: unknown, at: string, errors: string[]): Text {
  if (isObject(v) && typeof v.en === "string" && v.en.trim() && typeof v.ar === "string" && v.ar.trim()) return { en: v.en.trim(), ar: v.ar.trim() };
  errors.push(`${at} needs an en and an ar text`);
  return { en: "", ar: "" };
}

function condition(v: unknown, at: string, errors: string[]): Condition {
  const bad: Condition = { is: "followed_read_errors" };
  if (!isObject(v) || !CONDITION_NAMES.includes(v.is as never)) {
    errors.push(`${at} must name a condition: ${CONDITION_NAMES.join(", ")}`);
    return bad;
  }
  const allowed = v.is === "pref_unset" ? ["is", "key"] : ["is"];
  for (const key of Object.keys(v)) if (!allowed.includes(key)) errors.push(`${at}.${key} is not a parameter of ${String(v.is)}`);
  if (v.is !== "pref_unset") return { is: v.is as Exclude<Condition["is"], "pref_unset"> };
  if (typeof v.key !== "string" || !/^[A-Za-z]\w*(\.[A-Za-z]\w*)*$/.test(v.key)) {
    errors.push(`${at}.key must be a preference name such as "tamheer" or "linkedin.followedCompanies"`);
    return bad;
  }
  return { is: "pref_unset", key: v.key };
}

export type ParsedManifest = { ok: true; manifest: Manifest } | { ok: false; errors: string[] };

export function parseManifest(raw: unknown): ParsedManifest {
  if (!isObject(raw)) return { ok: false, errors: ["whats_new.json must be a JSON object"] };
  const errors: string[] = [];
  const { current, releaseUrl } = raw;
  if (!isVersion(current)) errors.push(`current must be a version such as "1.2.0", got ${JSON.stringify(current)}`);
  if (typeof releaseUrl !== "string" || !releaseUrl.includes("{version}") || !/^https:\/\//.test(releaseUrl)) {
    errors.push("releaseUrl must be an https link with {version} in it");
  }
  const releases: Release[] = [];
  if (!isObject(raw.releases)) errors.push("releases must be an object keyed by version");
  else {
    for (const [version, r] of Object.entries(raw.releases)) {
      if (!isVersion(version)) errors.push(`releases.${version}: the key must be a version such as "1.2.0"`);
      else if (isVersion(current) && compareVersions(version, current) > 0) errors.push(`releases.${version} is newer than current ${current}`);
      if (!isObject(r)) {
        errors.push(`releases.${version} must be an object with summary`);
        continue;
      }
      releases.push({ version, summary: text(r.summary, `releases.${version}.summary`, errors), draft: r.draft === true });
    }
  }
  const entries: Entry[] = [];
  const ids = new Set<string>();
  if (!Array.isArray(raw.entries)) errors.push("entries must be a list");
  else {
    raw.entries.forEach((e, i) => {
      const at = `entries[${i}]`;
      if (!isObject(e)) {
        errors.push(`${at} must be an object`);
        return;
      }
      if (typeof e.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(e.id)) errors.push(`${at}.id must be lower-case words joined by hyphens`);
      else if (ids.has(e.id)) errors.push(`${at}.id ${e.id} is used twice`);
      else ids.add(e.id);
      if (!isVersion(e.version)) errors.push(`${at}.version must be a version such as "1.2.0"`);
      else if (isVersion(current) && compareVersions(e.version, current) > 0) errors.push(`${at}.version ${e.version} is newer than current ${String(current)}`);
      if (typeof e.apply !== "string" || !e.apply.trim()) errors.push(`${at}.apply must say what the agent runs on a yes`);
      if (typeof e.rank !== "number" || !Number.isFinite(e.rank)) errors.push(`${at}.rank must be a number`);
      const replaces = e.replaces ?? [];
      if (!Array.isArray(replaces) || !replaces.every((r) => typeof r === "string")) errors.push(`${at}.replaces must be a list of entry ids`);
      for (const key of Object.keys(e)) {
        if (!["id", "version", "ask", "when", "apply", "replaces", "rank", "draft"].includes(key)) errors.push(`${at}.${key} is not a field of an entry`);
      }
      entries.push({
        id: String(e.id), version: String(e.version), ask: text(e.ask, `${at}.ask`, errors), when: condition(e.when, `${at}.when`, errors),
        apply: String(e.apply ?? "").trim(), replaces: Array.isArray(replaces) ? (replaces as string[]) : [], rank: Number(e.rank), draft: e.draft === true,
      });
    });
    for (const e of entries) for (const r of e.replaces) if (!ids.has(r)) errors.push(`${e.id} replaces ${r}, which is not an entry`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, manifest: { current: current as string, releaseUrl: releaseUrl as string, releases, entries } };
}

export function loadManifest(path = MANIFEST_PATH): ParsedManifest {
  try {
    return parseManifest(JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")));
  } catch (err) {
    return { ok: false, errors: [`cannot read ${path}: ${(err as Error).message}`] };
  }
}

// What the user already saw and answered, in profile/whats_new.json (private, git ignores profile/).
export interface State {
  // The newest version whose news was shown. Null on a copy that never saved one.
  seen: string | null;
  // Asked and put off: asked again at the next update, whatever its version.
  later: string[];
  never: string[];
  yes: string[];
}

export const statePath = (ws: Pick<Workspace, "prefs">) => join(dirname(ws.prefs), "whats_new.json");
const emptyState = (): State => ({ seen: null, later: [], never: [], yes: [] });

// A missing or unreadable file reads as nothing seen: the conditions keep the questions to what applies.
export function loadState(path: string): State {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return emptyState();
  }
  if (!isObject(raw)) return emptyState();
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return { seen: isVersion(raw.seen) ? raw.seen : null, later: list(raw.later), never: list(raw.never), yes: list(raw.yes) };
}

export function saveState(path: string, state: State): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, path);
}

// Records one answer; the last answer to an id wins.
export function answer(state: State, id: string, to: Answer): State {
  const without = (list: string[]) => list.filter((x) => x !== id);
  const next = { ...state, later: without(state.later), never: without(state.never), yes: without(state.yes) };
  const key = to === "later" ? "later" : to === "never" ? "never" : "yes";
  next[key] = [...next[key], id];
  return next;
}

// Saves the version as seen. A version older than the one already saved changes nothing.
export function markSeen(state: State, version: string): State {
  return state.seen && compareVersions(state.seen, version) >= 0 ? state : { ...state, seen: version };
}

// The user's settings and data a condition looks at. `readErrors`, `needsWindow`, `interestWaiting` and `recheckWaiting` open the database, so
// they run only when asked.
export interface Facts {
  prefs: Preferences;
  // preferences.json as written, or null when there is none. A key missing here is "unset"; `prefs` has defaults.
  raw: Obj | null;
  followed: string[];
  notFollowed: { name: string; reason: string }[];
  readErrors: () => string[];
  // The followed companies whose careers page checks for a real browser (last read, or stored, as needing a window you can see).
  needsWindow: () => string[];
  // The followed companies with a register-interest form or mailbox the person has neither marked done nor skipped.
  interestWaiting: () => string[];
  // Whether the app has something to check again that the person has not answered.
  recheckWaiting: () => boolean;
}

export function loadFacts(ws: Workspace): Facts {
  const parsed = loadPreferences(ws.prefs);
  let raw: Obj | null = null;
  if (existsSync(ws.prefs)) {
    try {
      const json: unknown = JSON.parse(readFileSync(ws.prefs, "utf8").replace(/^﻿/, ""));
      raw = isObject(json) ? json : null;
    } catch {
      raw = null;
    }
  }
  const list = loadCompanies(ws.companies, "followed");
  const followed: Company[] = list.ok ? list.companies : [];
  const match = companyMatcher(followed);
  const marker = readMarker(markerPath(ws));
  const notFollowed = (marker?.notFollowed ?? []).filter((n) => !match(n.name));
  return {
    // A preferences file the app cannot read leaves every condition about it false.
    prefs: parsed.ok ? parsed.prefs : defaultPrefs(),
    raw: parsed.ok ? raw : null,
    followed: followed.map((c) => c.name),
    notFollowed,
    readErrors: () =>
      withStore(ws, followed, (store) => followed.filter((c) => {
        const state = companyHealth(store, c).state;
        return state === "blocked" || state === "cant_reach";
      }).map((c) => c.name)),
    needsWindow: () =>
      withStore(ws, followed, (store) => followed.filter((c) => {
        const health = companyHealth(store, c);
        return health.state === "blocked" && health.why === "needs_visible";
      }).map((c) => c.name)),
    // A company followed on LinkedIn alone has no page, so no door.
    interestWaiting: () => {
      const skipped = new Set(loadSkipped(ws.skipped).interest);
      return withStore(ws, followed, (store) => followed.filter((c) => c.careersUrl !== null
        && (getCompanySource(store, c.name)?.doors ?? []).some((d) => (d.how === "form" || d.how === "mailbox") && d.doneAt === null && !skipped.has(d.url))).map((c) => c.name));
    },
    recheckWaiting: () => {
      if (!parsed.ok || !existsSync(ws.db)) return false;
      const store = openStore(ws.db, ws.repo);
      try {
        syncVerdicts(store, parsed.prefs);
        const found = recheckOf(store, atRest(parsed.prefs, followed));
        return found !== null && found.answer === null && found.groups.some((g) => g.state === "open" || g.state === "stopped");
      } finally {
        store.db.close();
      }
    },
  };
}

// Runs `read` on the user's database, or gives nothing when there is none yet or nobody is followed.
function withStore(ws: Workspace, followed: readonly Company[], read: (store: Store) => string[]): string[] {
  if (!existsSync(ws.db) || !followed.length) return [];
  const store = openStore(ws.db, ws.repo);
  try {
    return read(store);
  } finally {
    store.db.close();
  }
}

function defaultPrefs(): Preferences {
  const parsed = parsePreferences({});
  if (!parsed.ok) throw new Error("the default preferences did not parse");
  return parsed.prefs;
}

const NO_CAREERS_PAGE = /no careers page/i;
const lookup = (raw: Obj, key: string): unknown => key.split(".").reduce<unknown>((at, part) => (isObject(at) ? at[part] : undefined), raw);

export function holds(when: Condition, facts: Facts): boolean {
  switch (when.is) {
    case "linkedin_on_followed_off":
      return facts.prefs.linkedin.enabled && !facts.prefs.linkedin.followedCompanies && facts.followed.length > 0;
    case "no_careers_page_linkedin_on":
      return facts.prefs.linkedin.enabled && facts.notFollowed.some((n) => NO_CAREERS_PAGE.test(n.reason));
    case "followed_read_errors":
      return facts.readErrors().length > 0;
    case "needs_window_headless":
      return facts.prefs.browser.maxRung === "headless" && facts.needsWindow().length > 0;
    case "interest_tasks_waiting":
      return facts.interestWaiting().length > 0;
    case "recheck_waiting":
      return facts.recheckWaiting();
    case "pref_unset":
      // No preferences file means setup has not run; there is nothing to judge, so nothing is unset.
      return facts.raw !== null && (lookup(facts.raw, when.key) ?? null) === null;
  }
}

export interface Question {
  id: string;
  version: string;
  ask: Text;
  apply: string;
  rank: number;
}

export interface Skipped {
  version: string;
  summary: Text;
  url: string;
}

export interface WhatsNew {
  current: string;
  seen: string | null;
  questions: Question[];
  // Questions that applied but did not fit under the cap.
  more: number;
  releases: Skipped[];
}

export function whatsNew(manifest: Manifest, state: State, facts: Facts, { all = false }: { all?: boolean } = {}): WhatsNew {
  const { current } = manifest;
  const newer = (version: string) => (state.seen === null || compareVersions(version, state.seen) > 0) && compareVersions(version, current) <= 0;
  const real = manifest.entries.filter((e) => !e.draft);
  // Entries from releases the user has not seen, and the ones they put off before.
  const candidates = real.filter((e) => newer(e.version) || state.later.includes(e.id));
  // An entry that applies and supersedes another keeps the other from being asked, whatever the user said about it.
  const applies = new Map(candidates.map((e) => [e.id, holds(e.when, facts)]));
  const replaced = new Set(candidates.filter((e) => applies.get(e.id)).flatMap((e) => e.replaces));
  const asked = candidates
    .filter((e) => applies.get(e.id) && !replaced.has(e.id) && !state.never.includes(e.id) && !state.yes.includes(e.id))
    .sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
  const shown = all ? asked : asked.slice(0, CAP);
  const releases = manifest.releases
    .filter((r) => !r.draft && newer(r.version))
    .sort((a, b) => compareVersions(a.version, b.version))
    .map((r) => ({ version: r.version, summary: r.summary, url: manifest.releaseUrl.replace("{version}", r.version) }));
  return {
    current,
    seen: state.seen,
    questions: shown.map(({ id, version, ask, apply, rank }) => ({ id, version, ask, apply, rank })),
    more: asked.length - shown.length,
    releases,
  };
}

// The questions that applied and were not answered (the ones past the cap, or none the user got to) are kept as "later",
// so the next update offers them again. Runs before the version is saved.
export function carryOver(manifest: Manifest, state: State, facts: Facts): State {
  const unanswered = whatsNew(manifest, state, facts, { all: true }).questions.map((q) => q.id);
  return { ...state, later: [...state.later, ...unanswered.filter((id) => !state.later.includes(id))] };
}
