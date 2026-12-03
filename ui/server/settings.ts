// What the Settings and Preferences screens read and change in profile/preferences.json. A change is merged into the
// file as it is on disk, so fields they do not show (LinkedIn's places, beginner) stay as /setup wrote them, and the
// result is checked by the same parser every reader uses before anything is written.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BROWSER_WINDOWS, CADENCES, EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, isDay, parsePreferences, scoringChoice, WORK_MODES, type BrowserWindow,
  type EmploymentType, type ExperienceLevel, type Preferences, type WorkMode,
  type Schedule,
} from "./prefs.ts";
import type { Runtime, ScoringChoice } from "./scoring/runtimes.ts";

export type Filters = {
  // Monthly pay in riyals, or null for no minimum.
  salaryMin: number | null;
  places: string[];
  // Whether remote jobs pass: workModes includes remote. Sending it sets workModes to all three (true) or on-site and
  // hybrid (false), for the screens written before workModes.
  remote: boolean;
  // Empty allows every mode.
  workModes: WorkMode[];
  employmentTypes: EmploymentType[];
  excludeTitleTerms: string[];
  // The role list every source searches and the title gate tiers against.
  roles: string[];
  experience: ExperienceLevel[];
  // Each kind of programme: true keeps it, false sets it aside, null until the user answers.
  graduatePrograms: boolean | null;
  tamheer: boolean | null;
};

export type SettingsView = {
  scoring: ScoringChoice | null;
  // Which scoring runtimes this computer has.
  installed: Record<Runtime, boolean>;
  schedule: Schedule;
  browser: BrowserWindow;
  // Whether LinkedIn is one of the places the app looks for jobs.
  linkedin: boolean;
  // Whether pages are read although their robots.txt asks tools to stay out (a company can be allowed on its own too).
  readDespiteRobots: boolean;
  filters: Filters;
};

// A schedule as Settings sends it: pausedUntil null (or left out) resumes the checks.
export type ScheduleChange = Omit<Schedule, "pausedUntil"> & { pausedUntil?: string | null };
export type SettingsChange = { scoring?: ScoringChoice; schedule?: ScheduleChange; browser?: BrowserWindow; linkedin?: boolean; readDespiteRobots?: boolean; filters?: Partial<Filters> };

export function settingsView(prefs: Preferences, installed: Record<Runtime, boolean>): SettingsView {
  const salary = prefs.salaryMin;
  return {
    scoring: prefs.scoring,
    installed,
    schedule: prefs.schedule,
    browser: prefs.browser.maxRung,
    linkedin: prefs.linkedin.enabled,
    readDespiteRobots: prefs.browser.readDespiteRobots,
    filters: {
      // A minimum stated per year reads as its monthly share, the only period Settings shows.
      salaryMin: salary ? Math.round(salary.period === "year" ? salary.amount / 12 : salary.amount) : null,
      places: prefs.locations.allowed,
      remote: prefs.workModes.length === 0 || prefs.workModes.includes("remote"),
      workModes: prefs.workModes,
      employmentTypes: prefs.employmentTypes,
      excludeTitleTerms: prefs.excludeTitleTerms,
      roles: prefs.roles,
      experience: prefs.experience,
      graduatePrograms: prefs.graduatePrograms ?? null,
      tamheer: prefs.tamheer ?? null,
    },
  };
}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export class BadChange extends Error {}

const FILTER_KEYS = ["salaryMin", "places", "remote", "workModes", "employmentTypes", "excludeTitleTerms", "roles", "experience", "graduatePrograms", "tamheer"];

// A change from a request body, every field checked; unknown fields are refused.
export function parseChange(sent: unknown): SettingsChange {
  if (!isObject(sent) || Object.keys(sent).length === 0) throw new BadChange("send any of scoring, schedule, browser, linkedin, readDespiteRobots, filters");
  const unknown = Object.keys(sent).filter((k) => !["scoring", "schedule", "browser", "linkedin", "readDespiteRobots", "filters"].includes(k));
  if (unknown.length) throw new BadChange(`not a setting: ${unknown.join(", ")}`);
  const change: SettingsChange = {};
  if ("scoring" in sent) {
    const errors: string[] = [];
    const choice = scoringChoice(sent.scoring, "scoring.", errors);
    if (!choice) throw new BadChange(errors.join("; "));
    change.scoring = choice;
  }
  if ("schedule" in sent) {
    const s = sent.schedule;
    const paused = isObject(s) ? s.pausedUntil : undefined;
    const enabled = isObject(s) ? s.enabled : undefined;
    if (
      !isObject(s) || !CADENCES.includes(s.cadence as never) || typeof s.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time) || typeof s.notify !== "boolean" ||
      !(paused === undefined || paused === null || isDay(paused)) || !(enabled === undefined || typeof enabled === "boolean")
    ) {
      throw new BadChange(
        `schedule must be { cadence: ${CADENCES.join(" | ")}, time: "HH:MM", notify: true | false, pausedUntil?: "YYYY-MM-DD" | null, enabled?: true | false }`,
      );
    }
    change.schedule = {
      cadence: s.cadence, time: s.time, notify: s.notify, ...(isDay(paused) ? { pausedUntil: paused } : {}), ...(typeof enabled === "boolean" ? { enabled } : {}),
    } as Schedule;
  }
  if ("browser" in sent) {
    if (!BROWSER_WINDOWS.includes(sent.browser as BrowserWindow)) throw new BadChange(`browser must be ${BROWSER_WINDOWS.join(" or ")}`);
    change.browser = sent.browser as BrowserWindow;
  }
  if ("linkedin" in sent) {
    if (typeof sent.linkedin !== "boolean") throw new BadChange("linkedin must be true or false");
    change.linkedin = sent.linkedin;
  }
  if ("readDespiteRobots" in sent) {
    if (typeof sent.readDespiteRobots !== "boolean") throw new BadChange("readDespiteRobots must be true or false");
    change.readDespiteRobots = sent.readDespiteRobots;
  }
  if ("filters" in sent) {
    const f = sent.filters;
    if (!isObject(f) || Object.keys(f).some((k) => !FILTER_KEYS.includes(k))) throw new BadChange(`filters may hold ${FILTER_KEYS.join(", ")}`);
    const words = (v: unknown, key: string): string[] => {
      if (!Array.isArray(v) || v.some((w) => typeof w !== "string")) throw new BadChange(`filters.${key} must be a list of words`);
      return [...new Set((v as string[]).map((w) => w.trim()).filter(Boolean))];
    };
    const filters: Partial<Filters> = {};
    if ("salaryMin" in f) {
      if (f.salaryMin !== null && (typeof f.salaryMin !== "number" || !Number.isFinite(f.salaryMin) || f.salaryMin <= 0)) throw new BadChange("filters.salaryMin must be a positive number or null");
      filters.salaryMin = f.salaryMin === null ? null : Math.round(f.salaryMin as number);
    }
    if ("places" in f) filters.places = words(f.places, "places");
    if ("excludeTitleTerms" in f) filters.excludeTitleTerms = words(f.excludeTitleTerms, "excludeTitleTerms");
    if ("remote" in f) {
      if (typeof f.remote !== "boolean") throw new BadChange("filters.remote must be true or false");
      filters.remote = f.remote;
    }
    const choice = <T extends string>(key: string, allowed: readonly T[]): T[] => {
      const list = words(f[key], key);
      if (list.some((t) => !allowed.includes(t as T))) throw new BadChange(`filters.${key} may hold ${allowed.join(", ")}`);
      return list as T[];
    };
    if ("employmentTypes" in f) filters.employmentTypes = choice("employmentTypes", EMPLOYMENT_TYPES);
    if ("workModes" in f) filters.workModes = choice("workModes", WORK_MODES);
    if ("experience" in f) filters.experience = choice("experience", EXPERIENCE_LEVELS);
    if ("roles" in f) filters.roles = words(f.roles, "roles");
    for (const key of ["graduatePrograms", "tamheer"] as const) {
      if (!(key in f)) continue;
      const v = f[key];
      if (v !== null && typeof v !== "boolean") throw new BadChange(`filters.${key} must be true, false or null`);
      filters[key] = v;
    }
    change.filters = filters;
  }
  return change;
}

function readRaw(path: string): Obj {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  const raw: unknown = JSON.parse(text.replace(/^﻿/, ""));
  if (!isObject(raw)) throw new BadChange(`${path} is not a JSON object`);
  return raw;
}

// Writes the change into the preferences file and returns the preferences now in effect. Applying the same change
// twice leaves the same file. Throws BadChange when the file would no longer parse.
export function applyChange(path: string, change: SettingsChange): Preferences {
  const raw = readRaw(path);
  // A new runtime and model keep the user's auto and perCheck answers.
  if (change.scoring) raw.scoring = { ...(isObject(raw.scoring) ? raw.scoring : {}), ...change.scoring };
  if (change.schedule) raw.schedule = change.schedule;
  if (change.browser) raw.browser = { ...(isObject(raw.browser) ? raw.browser : {}), maxRung: change.browser };
  if (change.readDespiteRobots !== undefined) raw.browser = { ...(isObject(raw.browser) ? raw.browser : {}), readDespiteRobots: change.readDespiteRobots };
  // The places and the followed-company search stay as /setup wrote them; only the switch changes.
  if (change.linkedin !== undefined) raw.linkedin = { ...(isObject(raw.linkedin) ? raw.linkedin : {}), enabled: change.linkedin };
  const f = change.filters;
  if (f) {
    if (f.salaryMin !== undefined) {
      if (f.salaryMin === null) delete raw.salaryMin;
      else {
        const currency = isObject(raw.salaryMin) && typeof raw.salaryMin.currency === "string" ? raw.salaryMin.currency : "SAR";
        raw.salaryMin = { amount: f.salaryMin, currency, period: "month" };
      }
    }
    const locations = isObject(raw.locations) ? raw.locations : {};
    if (f.places !== undefined) locations.allowed = f.places;
    // The older switch is written as workModes, and the file's own locations.remote goes, so the two never disagree.
    const modes = f.workModes ?? (f.remote === undefined ? undefined : f.remote ? [...WORK_MODES] : ["onsite", "hybrid"]);
    if (modes !== undefined) {
      raw.workModes = modes;
      delete locations.remote;
    }
    if (f.places !== undefined || modes !== undefined) raw.locations = locations;
    if (f.employmentTypes !== undefined) raw.employmentTypes = f.employmentTypes;
    if (f.experience !== undefined) raw.experience = f.experience;
    if (f.roles !== undefined) raw.roles = f.roles;
    if (f.excludeTitleTerms !== undefined) raw.excludeTitleTerms = f.excludeTitleTerms;
    for (const key of ["graduatePrograms", "tamheer"] as const) {
      if (f[key] === null) delete raw[key];
      else if (f[key] !== undefined) raw[key] = f[key];
    }
  }
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new BadChange(parsed.errors.join("\n"));
  writeFileSync(path, JSON.stringify(raw, null, 2) + "\n");
  return parsed.prefs;
}

// What "Check for updates" found, as one answer. It only fetches and compares: nothing is merged and no file changes,
// because the person's own AI agent does the update (`privacy.py update`, and .claude/rules/privacy.md), and can keep
// whatever they changed. `newer` says how far behind this copy is, the latest release tag and its title (the tag's own
// words, or the newest change when the project has no tag), up to two things that changed, and whether this copy has
// local changes to tracked files. `unknown` is a check that could not be made: no branch to compare with, or no answer
// from the remote.
export type UpdateCheck =
  | { state: "current" }
  | { state: "newer"; behind: number; tag: string | null; title: string; changes: string[]; localChanges: boolean }
  | { state: "unknown"; why: "no_branch" | "offline" };

// The folder the app's code is in, whichever folder holds the user's files.
const APP_ROOT = join(import.meta.dir, "..", "..");
const FETCH_SECONDS = 25;

// "feat(inbox): set aside a student-only posting" as a person reads it: "Set aside a student-only posting".
const plain = (subject: string) => subject.replace(/^\w+(?:\([^)]*\))?!?:\s*/, "").replace(/^./, (c) => c.toUpperCase());

export async function checkForUpdate(root = APP_ROOT): Promise<UpdateCheck> {
  const git = async (...args: string[]): Promise<{ ok: boolean; out: string }> => {
    const proc = Bun.spawn(["git", ...args], {
      cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    const timer = setTimeout(() => proc.kill(), FETCH_SECONDS * 1000);
    try {
      const [out] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      return { ok: (await proc.exited) === 0, out: out.trim() };
    } finally {
      clearTimeout(timer);
    }
  };
  const follows = await git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}");
  if (!follows.ok) return { state: "unknown", why: "no_branch" };
  const [remote, ...branch] = follows.out.split("/");
  const fetched = await git("fetch", "--quiet", "--tags", remote!, branch.join("/"));
  if (!fetched.ok) return { state: "unknown", why: "offline" };
  const behind = Number((await git("rev-list", "--count", "HEAD..FETCH_HEAD")).out);
  if (!(behind > 0)) return { state: "current" };
  const subjects = (await git("log", "--no-merges", "--format=%s", "-n", "2", "HEAD..FETCH_HEAD")).out.split(/\r?\n/).filter(Boolean).map(plain);
  const tag = (await git("describe", "--tags", "--abbrev=0", "FETCH_HEAD")).out || null;
  const named = tag ? (await git("tag", "-l", "--format=%(contents:subject)", tag)).out : "";
  const newest = (await git("log", "-1", "--format=%s", "FETCH_HEAD")).out;
  // Tracked files only: the profile files /setup filled in are marked for git to leave alone, so they never count.
  const localChanges = (await git("status", "--porcelain", "--untracked-files=no")).out !== "";
  return { state: "newer", behind, tag, title: plain(named || newest), changes: subjects, localChanges };
}
