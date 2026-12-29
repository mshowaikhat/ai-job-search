// bun scripts/setup_apply.ts [--section <id>] [--answers <file>] [--root <dir>] [--finish] [--open] [--no-system]
//
// Writes every file the app reads from the answers /setup collected, so the agent never edits them by hand.
// The answers file (default <root>/profile/setup-answers.json) is one JSON object keyed by the question ids in
// setup_questions.ts; /setup adds each answer as it is given and runs this again. An answer is applied once: this takes
// it out of the file when it is written, so the file only ever holds what is still to do, and what the person changes
// afterwards, in the app or by /apply, stays until they answer again. What stays in the file is an answer that could not
// be applied, and, until setup finishes, the facts, place and goals that later drafts are filled from (they only fill
// placeholders). --section applies one answer and leaves the rest of the file alone.
//
//   preferences  profile/preferences.json, checked with the app's own parser before it is written
//   companies    profile/followed_companies.json; every company the user named is followed or reported by name
//   profile      the private profile copies under profile/ (the overlay's copies): the placeholders that hold facts (name,
//                contact, education, experience, skills) filled from the structured fields in the answer, prose from
//                drafts the agent wrote, the template's instruction comments stripped, and a check that every name and
//                number in the result is in the CV text (profile_facts.ts)
//   schedule     the Windows scheduled task, installed or removed
//   shortcut     the desktop shortcut, created or removed (shortcut.ps1)
//   marker       profile/setup.json: what was answered, and with --finish, that setup is complete
//
// --finish refuses while a question is unanswered and names it. --open then starts the app and opens the Inbox.
// --no-system skips the scheduled task, the shortcut and --open, and says what it would have done (dry runs).
// Exits 1 when anything could not be done, after saying what.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { followCompany, linkedinCompanySlug, loadCompanies } from "../server/companies.ts";
import { getCompanySource, open as openStore, setCompanySource } from "../server/db/index.ts";
import { nameDoubt, type Discovery } from "../server/discover/discover.ts";
import { isInterest } from "../server/discover/doors.ts";
import { parsePreferences, PERIODS, type Period } from "../server/prefs.ts";
import { linkedinFor } from "../server/source_choice.ts";
import { BROWSER_WINDOWS, CADENCES, chosenPerCheck, EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, WORK_MODES } from "../server/choices.ts";
import { markerPath, readMarker, type SetupMarker } from "../server/setup_marker.ts";
import { canonicalPlace } from "../server/text.ts";
import { workspace } from "../server/workspace.ts";
import { parseCli } from "./args.ts";
import { fillProfile, stripSetupComments, unsupported, type Facts } from "./profile_facts.ts";
import { claudeSignIn } from "./setup_checks.ts";
import { QUESTION_IDS, type QuestionId } from "./setup_questions.ts";

const UI_DIR = join(import.meta.dir, "..");
const OVERLAY = JSON.parse(readFileSync(join(import.meta.dir, "profile_overlay.json"), "utf8")) as { root: string; paths: string[] };

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export type Schedule = { cadence: string; time: string; notify: boolean };
// `named` is every company the user named; each follow or notFollowed entry may say which of those names it answers
// (`named`) when its own name differs, as "Saudi Telecom" is followed as stc.
// `found` is what setup_companies.ts's discovery found for a company it searched for, kept as it printed it.
// A company with no careers page, which the user chose to follow on LinkedIn alone, is `{ name, linkedinOnly: true }`:
// it has no link, and it needs LinkedIn on with the search of followed companies.
// `interest`: companies with no job list, only a form or a mailbox to register interest (setup_companies.ts). They are
// listed on the Companies screen, and the person is told to register by hand, once.
export type Companies = {
  named: string[];
  // Either kind of entry may carry `linkedinUrl`, the company's LinkedIn page (https://www.linkedin.com/company/<slug>):
  // it is stored with the company, and LinkedIn is then searched for that company, not for its name.
  follow: ({ name: string; careersUrl: string; named?: string; found?: Discovery; linkedinUrl?: string } | { name: string; linkedinOnly: true; named?: string; linkedinUrl?: string })[];
  interest?: { name: string; careersUrl: string; named?: string; found?: Discovery; linkedinUrl?: string }[];
  notFollowed: { name: string; reason: string; named?: string }[];
};
export type Answers = Partial<{
  language: "en" | "ar";
  beginner: boolean;
  // `files` are drafts the agent wrote (prose), `facts` are the fields that fill placeholders (profile_facts.ts), and
  // `sources` are text files holding what the profile was built from (the CV text, the user's own words): every name and
  // number in the written profile is checked against them.
  profile: { files?: Record<string, string>; facts?: Facts; sources?: string[] };
  // The place line of the CV and the profile ("Riyadh, Saudi Arabia"), or null to leave it off.
  cvLocation: string | null;
  // Up to three goals in the user's words; [] when they gave none.
  careerGoals: string[];
  roles: string[];
  experience: string[];
  student: boolean;
  graduatePrograms: boolean;
  tamheer: boolean;
  // Cities and regions in order of preference, first choice first.
  places: string[];
  workModes: string[];
  employmentTypes: string[];
  pay: { amount: number; currency: string; period: Period } | null;
  leaveOut: string[];
  linkedin: { enabled: boolean; followedCompanies?: boolean; locations?: string[] };
  companies: Companies;
  scoring: { runtime: string; model: string; effort: string | null } | null;
  scheduledScoring: { auto: boolean; perCheck?: number; perCheckSet?: boolean };
  schedule: Schedule | "off";
  browser: "headless" | "visible";
  browseExtension: boolean;
  shortcut: boolean;
}>;

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string" && s.trim() !== "");
const listOf = (allowed: readonly string[]) => (v: unknown): v is string[] => strings(v) && v.every((s) => allowed.includes(s));
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
// A discovery as setup_companies.ts prints it: a way to read the careers page and the trail that found it.
const isDiscovery = (v: unknown): v is Discovery => {
  if (!isObject(v) || !isObject(v.method) || !Array.isArray(v.trail)) return false;
  const m = v.method;
  const method = m.kind === "none" || (m.kind === "list" && typeof m.url === "string") || (m.kind === "reader" && [m.url, m.vendor, m.board].every((s) => typeof s === "string"));
  const doors = v.doors === undefined || (Array.isArray(v.doors) && v.doors.every((d) => isObject(d) && [d.program, d.how, d.url, d.label].every((s) => typeof s === "string")));
  return method && doors && v.trail.every((s) => isObject(s) && typeof s.url === "string" && typeof s.depth === "number" && typeof s.result === "string");
};

// What is wrong with the facts in a profile answer, in the words of the first problem; null when they are fine.
export function factsProblem(f: unknown): string | null {
  if (!isObject(f)) return "facts must be an object";
  const text = (k: string) => f[k] === undefined || typeof f[k] === "string" || (f[k] === null && ["email", "phone", "linkedin", "github", "headline", "constraints"].includes(k));
  for (const k of ["name", "firstName", "lastName", "email", "phone", "linkedin", "github", "headline", "status", "constraints", "cvLanguage", "workAuthorization", "permitLimits"]) {
    if (!text(k)) return `facts.${k} must be text${["email", "phone", "linkedin", "github", "headline", "constraints"].includes(k) ? " or null to leave it out" : ""}`;
  }
  const list = (k: string, fields: Record<string, boolean>) => {
    const items = f[k];
    if (items === undefined) return null;
    if (!Array.isArray(items)) return `facts.${k} must be a list`;
    for (const [i, item] of items.entries()) {
      if (!isObject(item)) return `facts.${k}[${i}] must be an object`;
      for (const [field, required] of Object.entries(fields)) {
        if (field === "bullets" ? !(strings(item[field]) || (!required && item[field] === undefined)) : typeof item[field] !== "string" && (required || item[field] !== undefined)) {
          return `facts.${k}[${i}].${field} must be ${field === "bullets" ? "a list of text" : "text"}`;
        }
      }
    }
    return null;
  };
  const bad = list("languages", { language: true, level: true, notes: false }) ?? list("education", { degree: true, years: true, institution: true, topics: false, thesis: false })
    ?? list("experience", { title: true, company: true, start: true, end: true, location: false, bullets: true });
  if (bad) return bad;
  if (f.skills !== undefined && !(isObject(f.skills) && Object.entries(f.skills).every(([k, v]) => ["primary", "secondary", "domain", "tools", "lacking"].includes(k) && Array.isArray(v) && v.every((s) => typeof s === "string")))) {
    return "facts.skills must be { primary, secondary, domain, tools, lacking }, each a list of text";
  }
  if (f.sections !== undefined && !(isObject(f.sections) && Object.values(f.sections).every((v) => Array.isArray(v) && v.every((s) => typeof s === "string")))) {
    return "facts.sections must map a heading to a list of text (an empty list leaves the section out)";
  }
  if (f.tokens !== undefined && !(isObject(f.tokens) && Object.values(f.tokens).every((v) => v === null || typeof v === "string"))) return "facts.tokens must map a placeholder name to text or null";
  for (const k of ["skipped", "confirmed"]) if (f[k] !== undefined && !(Array.isArray(f[k]) && (f[k] as unknown[]).every((s) => typeof s === "string"))) return `facts.${k} must be a list of text`;
  return null;
}

// Each answer's shape, with what to write when it is wrong. The values themselves are checked again by the app's
// parser when they become preferences.
const CHECKS: Record<QuestionId, [(v: unknown) => boolean, string]> = {
  language: [(v) => v === "en" || v === "ar", '"en" or "ar"'],
  beginner: [(v) => typeof v === "boolean", "true or false"],
  profile: [(v) => isObject(v) && (v.files === undefined || (isObject(v.files) && Object.values(v.files).every((p) => typeof p === "string")))
    && (v.facts === undefined || factsProblem(v.facts) === null) && (v.sources === undefined || strings(v.sources)),
    '{ "files": { "<profile file>": "<draft path>" }, "facts": { ... }, "sources": ["<text file>"] }, with { "files": {} } when nothing changed'],
  cvLocation: [(v) => v === null || (typeof v === "string" && v.trim() !== ""), 'text such as "Riyadh, Saudi Arabia", or null to leave the place off the CV'],
  careerGoals: [(v) => strings(v) && v.length <= 3, "a list of up to three goals, [] for none"],
  roles: [strings, "a list of job titles"],
  experience: [listOf(EXPERIENCE_LEVELS), `a list of ${EXPERIENCE_LEVELS.join(", ")}`],
  student: [(v) => typeof v === "boolean", "true or false"],
  graduatePrograms: [(v) => typeof v === "boolean", "true or false"],
  tamheer: [(v) => typeof v === "boolean", "true or false"],
  places: [(v) => Array.isArray(v) && v.every((s) => typeof s === "string" && s.trim() !== ""), "a list of cities or regions, [] for anywhere"],
  workModes: [listOf(WORK_MODES), `a list of ${WORK_MODES.join(", ")}`],
  employmentTypes: [listOf(EMPLOYMENT_TYPES), `a list of ${EMPLOYMENT_TYPES.join(", ")}`],
  pay: [(v) => v === null || (isObject(v) && typeof v.amount === "number" && typeof v.currency === "string" && PERIODS.includes(v.period as Period)),
    '{ "amount": 8000, "currency": "SAR", "period": "month" }, or null for no minimum'],
  leaveOut: [(v) => Array.isArray(v) && v.every((s) => typeof s === "string" && s.trim() !== ""), "a list of title words, [] for none"],
  linkedin: [(v) => isObject(v) && typeof v.enabled === "boolean" && (v.followedCompanies === undefined || typeof v.followedCompanies === "boolean")
    && (v.locations === undefined || strings(v.locations)), '{ "enabled": true, "followedCompanies": true, "locations": ["Riyadh, Saudi Arabia"] }'],
  companies: [(v) => isObject(v) && Array.isArray(v.named) && v.named.every((s) => typeof s === "string")
    && Array.isArray(v.follow) && v.follow.every((c) => isObject(c) && typeof c.name === "string"
      && (c.linkedinUrl === undefined || (typeof c.linkedinUrl === "string" && linkedinCompanySlug(c.linkedinUrl) !== null))
      && (c.linkedinOnly === true ? c.careersUrl === undefined && c.found === undefined : typeof c.careersUrl === "string" && c.linkedinOnly === undefined && (c.found === undefined || isDiscovery(c.found))))
    && (v.interest === undefined || (Array.isArray(v.interest) && v.interest.every((c) => isObject(c) && typeof c.name === "string" && typeof c.careersUrl === "string" && (c.found === undefined || isDiscovery(c.found)))))
    && Array.isArray(v.notFollowed) && v.notFollowed.every((c) => isObject(c) && typeof c.name === "string" && typeof c.reason === "string"),
    '{ "named": [...], "follow": [{ "name", "careersUrl", "linkedinUrl"? } or { "name", "linkedinOnly": true, "linkedinUrl"? }], "interest"?: [{ "name", "careersUrl" }], "notFollowed": [{ "name", "reason" }] }, where a linkedinUrl is a LinkedIn company page such as https://www.linkedin.com/company/acme'],
  scoring: [(v) => v === null || (isObject(v) && typeof v.runtime === "string" && typeof v.model === "string"),
    '{ "runtime": "claude", "model": "<as listed>", "effort": "<level>" | null }, or null for decide later'],
  scheduledScoring: [(v) => isObject(v) && typeof v.auto === "boolean" && (v.perCheck === undefined || Number.isInteger(v.perCheck)) && (v.perCheckSet === undefined || typeof v.perCheckSet === "boolean"),
    '{ "auto": true }, or { "auto": true, "perCheck": 40, "perCheckSet": true } for a limit the user named'],
  schedule: [(v) => v === "off" || (isObject(v) && CADENCES.includes(v.cadence as never) && typeof v.time === "string" && typeof v.notify === "boolean"),
    `"off", or { "cadence": ${CADENCES.join(" | ")}, "time": "18:00", "notify": true }`],
  browser: [(v) => BROWSER_WINDOWS.includes(v as never), BROWSER_WINDOWS.join(" or ")],
  browseExtension: [(v) => typeof v === "boolean", "true or false"],
  shortcut: [(v) => typeof v === "boolean", "true or false"],
};

export function parseAnswers(raw: unknown): { ok: true; answers: Answers } | { ok: false; errors: string[] } {
  if (!isObject(raw)) return { ok: false, errors: ["the answers must be one JSON object keyed by question id"] };
  const errors: string[] = [];
  for (const [id, value] of Object.entries(raw)) {
    const check = CHECKS[id as QuestionId];
    if (!check) errors.push(`${id} is not a setup question (questions: ${QUESTION_IDS.join(", ")})`);
    else if (!check[0](value)) {
      const facts = id === "profile" && isObject(value) && value.facts !== undefined ? factsProblem(value.facts) : null;
      // The profile holds the user's own details, so a wrong one is named by its field and never printed back.
      errors.push(facts ? `profile: ${facts}` : id === "profile" ? `profile must be ${check[1]}` : `${id} must be ${check[1]}, got ${JSON.stringify(value)}`);
    }
  }
  const companies = raw.companies as Companies | undefined;
  if (!errors.length && companies) {
    const accounted = [...companies.follow, ...(companies.interest ?? []), ...companies.notFollowed].flatMap((c) => [c.name, ...(c.named ? [c.named] : [])]);
    const lost = companies.named.filter((n) => !accounted.some((a) => sameName(a, n)));
    if (lost.length) errors.push(`companies: ${lost.join(", ")} ${lost.length === 1 ? "was" : "were"} named but is neither followed nor reported in notFollowed with a reason`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, answers: raw as Answers };
}

// The name the app stores for a place the user typed: a Saudi city or region by its one name, in either language and any
// common spelling (server/text.ts), else the text as typed, trimmed.
export function storedPlace(text: string): string {
  return canonicalPlace(text) ?? text.trim();
}

// The preferences file after the answers, from the file as it is. Keys no answer names stay as they are.
export function preferencesFrom(current: Obj, a: Answers): { raw: Obj; pending: Obj; errors: string[] } {
  const raw: Obj = structuredClone(current);
  const sub = (key: string): Obj => (isObject(raw[key]) ? (raw[key] as Obj) : (raw[key] = {}));
  const pending: Obj = {};

  if (a.beginner !== undefined) {
    if (a.beginner) raw.beginner = true;
    else delete raw.beginner;
  }
  if (a.roles) {
    raw.roles = a.roles;
    if (isObject(raw.linkedin)) delete (raw.linkedin as Obj).keywords;
  }
  if (a.experience) raw.experience = a.experience;
  if (a.student !== undefined) raw.student = a.student;
  if (a.graduatePrograms !== undefined) raw.graduatePrograms = a.graduatePrograms;
  if (a.tamheer !== undefined) raw.tamheer = a.tamheer;
  if (a.places) {
    const stored = a.places.map(storedPlace);
    sub("locations").allowed = stored.filter((p, i) => stored.findIndex((q) => sameName(q, p)) === i);
  }
  if (a.workModes) {
    raw.workModes = a.workModes;
    if (isObject(raw.locations)) delete (raw.locations as Obj).remote;
  }
  if (a.employmentTypes) raw.employmentTypes = a.employmentTypes;
  if (a.pay !== undefined) {
    if (a.pay) raw.salaryMin = { amount: a.pay.amount, currency: a.pay.currency.toUpperCase(), period: a.pay.period };
    else delete raw.salaryMin;
  }
  if (a.leaveOut) raw.excludeTitleTerms = a.leaveOut;
  if (a.linkedin) {
    const li = sub("linkedin");
    li.enabled = a.linkedin.enabled;
    if (a.linkedin.followedCompanies !== undefined) li.followedCompanies = a.linkedin.followedCompanies;
    if (a.linkedin.locations) li.locations = a.linkedin.locations;
  }
  if (a.scoring !== undefined) {
    const kept = isObject(raw.scoring) ? raw.scoring : {};
    raw.scoring = a.scoring && { ...kept, runtime: a.scoring.runtime, model: a.scoring.model, effort: a.scoring.effort ?? null };
  }
  // enabled says whether the scheduled task should exist; the app's Settings reads it the same way.
  if (a.schedule === "off") sub("schedule").enabled = false;
  else if (a.schedule) Object.assign(sub("schedule"), { enabled: true, cadence: a.schedule.cadence, time: a.schedule.time, notify: a.schedule.notify });
  if (a.browser) sub("browser").maxRung = a.browser;
  if (a.browseExtension !== undefined) sub("browser").browseExtension = a.browseExtension;

  // Scoring after each check belongs to the scoring choice; with no AI chosen yet it waits in the marker and is written
  // by the run that saves one.
  if (a.scheduledScoring) {
    const { auto, perCheckSet } = a.scheduledScoring;
    // Answers saved before the limit went hold the 24 every setup wrote.
    const perCheck = chosenPerCheck(a.scheduledScoring.perCheck, perCheckSet);
    if (isObject(raw.scoring)) {
      const s = raw.scoring as Obj;
      s.auto = auto;
      delete s.perCheck;
      delete s.perCheckSet;
      if (perCheck !== undefined) Object.assign(s, { perCheck, perCheckSet: true });
    } else pending.scheduledScoring = a.scheduledScoring;
  }

  const parsed = parsePreferences(raw);
  return { raw, pending, errors: parsed.ok ? [] : parsed.errors };
}

// Converges `path` on `text`: writes through a temporary file and a rename, and only when the bytes differ.
function writeIfChanged(path: string, text: string): boolean {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
  return true;
}

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";

function run(cmd: string[], cwd: string, input?: string, env?: Record<string, string>) {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, input, encoding: "utf8", windowsHide: true, env: { ...process.env, ...env } });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  return { ok: r.status === 0, out: out || (r.error ? r.error.message : `exit ${r.status}`) };
}

import { PYTHON } from "../server/python.ts";
const powershell = (script: string, args: string[]) =>
  ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dir, script), ...args];

// The [PLACEHOLDER] tokens a profile text still holds. A token quoted in backticks is prose about a token, an option
// of a LaTeX command (\usepackage[T1]{fontenc}) is code, and so is one glued to a name ([MPM]AutoInstall=1).
export function placeholdersIn(text: string): string[] {
  return [...new Set(text.replace(/`[^`\n]*`/g, "").match(/(?<!\\[A-Za-z]+)\[[A-Z][A-Z0-9_]+\](?![A-Za-z0-9=])/g) ?? [])];
}

// The files whose placeholders hold facts the structured fields fill, so they are written without a draft. The others
// (the behavioral profile, writing style, interview stories, search queries) are prose and come from drafts.
const FILLED_FROM_FACTS = ["CLAUDE.md", ".claude/skills/job-application-assistant/01-candidate-profile.md", ".claude/skills/job-application-assistant/04-job-evaluation.md",
  ".claude/skills/job-application-assistant/05-cv-templates.md", ".claude/skills/job-application-assistant/06-cover-letter-templates.md", "cv/main_example.tex"];

const lf = (text: string) => text.replace(/^﻿/, "").replace(/\r\n/g, "\n");

// The private copy of one overlay file, made the way the overlay hook makes it on first read (so its update base is
// recorded). Returns its path.
function privateCopy(repo: string, path: string): string {
  const copy = join(repo, OVERLAY.root, path);
  if (existsSync(copy)) return copy;
  const event = JSON.stringify({ tool_name: "Read", tool_input: { file_path: join(repo, path) }, cwd: repo });
  const made = run([PYTHON, join(import.meta.dir, "profile_overlay.py"), "pretooluse"], repo, event, { CLAUDE_PROJECT_DIR: repo });
  if (!existsSync(copy)) throw new Error(`could not make the private copy of ${path}: ${made.out}`);
  return copy;
}

const CADENCE_WORDS: Record<string, string> = {
  weekdays: "Sunday to Thursday", daily: "every day", every_3_days: "every 3 days", weekly: "every Thursday, with a summary of the week",
};

export interface Report {
  done: string[];
  problems: string[];
  // The answers a later run still needs: what could not be applied, and, until setup finishes, what fills the profile.
  left: Answers;
}

export interface Options {
  finish?: boolean;
  open?: boolean;
  system?: boolean;
  // Whether Claude Code is signed in; the real check is `claude auth status`. Only asked when the answers choose Claude
  // Code for scoring, and by default only when system steps are on.
  signIn?: () => { ok: boolean; message: string };
  // The one question this run asked about; nothing that waits from an earlier run is applied then.
  section?: QuestionId;
}

export async function apply(repo: string, given: Answers, { finish = false, open = false, system = true, signIn, section }: Options = {}): Promise<Report> {
  const ws = workspace(repo);
  const done: string[] = [];
  const problems: string[] = [];
  const rel = (p: string) => relative(repo, p).replace(/\\/g, "/");

  const path = markerPath(ws);
  const before: SetupMarker = readMarker(path) ?? { version: 1, answered: [] };

  let current: Obj = {};
  if (existsSync(ws.prefs)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(ws.prefs, "utf8").replace(/^﻿/, ""));
      current = isObject(parsed) ? parsed : {};
    } catch (err) {
      return { done, problems: [`${rel(ws.prefs)} is not valid JSON (${(err as Error).message}); nothing was written`], left: given };
    }
  }

  // Scoring with Claude Code is switched on only when Claude Code is signed in: otherwise every score would fail with
  // "Not logged in" and the user would not know why. Until then the choice waits in the marker, and the first run that
  // finds Claude Code signed in switches it on. A new scoring answer replaces a waiting one, and so does another choice
  // made in the app since: `scoringWas` is the scoring the preferences held when the wait began.
  let answers = given;
  const overtaken = isObject(current.scoring) && JSON.stringify(current.scoring) !== JSON.stringify(before.pending?.scoringWas);
  const waitingScoring = answers.scoring === undefined && !section && !overtaken ? (before.pending?.scoring as Answers["scoring"]) : undefined;
  const chosen = waitingScoring ?? answers.scoring;
  let scoringWaits = false;
  if (chosen?.runtime === "claude") {
    const check = (signIn ?? (system ? claudeSignIn : () => ({ ok: true, message: "" })))();
    if (check.ok) {
      answers = { ...answers, scoring: chosen };
      if (waitingScoring) done.push("Claude Code is signed in now, so scoring with it is on.");
    } else {
      const { scoring: _waits, ...rest } = answers;
      answers = rest;
      scoringWaits = true;
      done.push(`Saved Claude Code for scoring; it is switched on once Claude Code is signed in. ${check.message}`);
    }
  }

  // Preferences first: the schedule installs from them. An answer on scoring after checks given before any AI was
  // chosen waits in the marker until one is.
  const waiting = isObject(current.scoring) ? undefined : (before.pending?.scheduledScoring as Answers["scheduledScoring"]);
  const prefs = preferencesFrom(current, answers.scoring && !answers.scheduledScoring && waiting ? { ...answers, scheduledScoring: waiting } : answers);
  if (prefs.errors.length) return { done, problems: prefs.errors.map((e) => `preferences: ${e}; nothing was written`), left: given };
  done.push(writeIfChanged(ws.prefs, json(prefs.raw)) ? `Saved your choices in ${rel(ws.prefs)}.` : `${rel(ws.prefs)} already holds these choices.`);
  if (prefs.pending.scheduledScoring) done.push("Your answer on scoring after each check applies once you choose an AI for scoring.");

  const left: Answers = {};
  if (answers.companies) {
    const failed: Companies["follow"] = [];
    const { follow, notFollowed, interest = [] } = answers.companies;
    const added: string[] = [];
    const addedOnLinkedIn: string[] = [];
    const already: string[] = [];
    // A company with no careers page is read on LinkedIn alone, so it is followed only when the preferences these
    // answers leave have LinkedIn on with the search of followed companies.
    const settings = parsePreferences(prefs.raw);
    const linkedinOn = settings.ok && linkedinFor(settings.prefs.linkedin);
    // What discovery found is stored as the app's own follow stores it, so the first check reads the company the way
    // it was found. A link the user gave instead of the one found has nothing found to store.
    const store = [...follow, ...interest].some((c) => "found" in c && c.found) ? openStore(ws.db, repo) : null;
    // The forms and mailboxes the person registers interest at by hand, once: company, then each link.
    const register: string[] = [];
    try {
      for (const c of [...follow, ...interest]) {
        if ("linkedinOnly" in c) {
          if (!linkedinOn) {
            problems.push(`${c.name} was not followed: with no careers page it can only be followed on LinkedIn, and LinkedIn is not on with the search of followed companies. Turn that on (/setup --section linkedin), or give a careers link, or skip ${c.name}.`);
            failed.push(c);
            continue;
          }
          const r = followCompany(ws.companies, { name: c.name, careersUrl: null, ...(c.linkedinUrl && { linkedinUrl: c.linkedinUrl }) });
          if (!r.ok) {
            problems.push(`could not follow ${c.name}: ${r.errors.join("; ")}`);
            failed.push(c);
          } else (r.added ? addedOnLinkedIn : already).push(c.name);
          continue;
        }
        // The LinkedIn page discovery saw on the site is kept even when the answer left it out.
        const page = c.linkedinUrl ?? c.found?.linkedin;
        const r = followCompany(ws.companies, { name: c.name, careersUrl: c.careersUrl, ...(page && { linkedinUrl: page }) });
        if (!r.ok) {
          problems.push(`could not follow ${c.name}: ${r.errors.join("; ")}`);
          failed.push(c);
        } else {
          (r.added ? added : already).push(c.name);
          const method = c.found?.method;
          // What was found is stored when it is the page being followed, or, with no job list, the doors it showed.
          const usable = method && (method.kind !== "none" ? method.url === c.careersUrl : !!c.found?.doors?.some((d) => d.how === "list" || isInterest(d)));
          // A page discovery was not sure of reaches these lists only with the user's yes (setup.md moves it from
          // `confirm`), so the doubt that led its trail is answered and is not stored.
          const found = usable ? { ...c.found!, trail: nameDoubt(c.found!.trail) ? c.found!.trail.slice(1) : c.found!.trail } : null;
          const stored = store && found ? getCompanySource(store, r.company.name) : null;
          // A source an earlier run stored with that doubt is stored again without it.
          const doubted = stored?.startUrl === c.careersUrl && nameDoubt(stored.trail) !== null;
          if (store && found && (r.added || !stored || doubted)) {
            setCompanySource(store, r.company.name, { startUrl: c.careersUrl, method: found.method, trail: found.trail, doors: found.doors ?? [] });
          }
          const tasks = (found?.doors ?? []).filter(isInterest).map((d) => d.url);
          if (tasks.length) register.push(`${c.name}: ${tasks.join(", ")}`);
          else if (interest.includes(c as (typeof interest)[number])) register.push(`${c.name}: ${c.careersUrl}`);
        }
      }
    } finally {
      store?.db.close();
    }
    if (failed.length) {
      const waits = (list: Companies["follow"]) => list.filter((c) => failed.includes(c));
      left.companies = { named: failed.map((c) => c.named ?? c.name), follow: waits(follow), ...(waits(interest).length && { interest: waits(interest) as Companies["interest"] }), notFollowed: [] };
    }
    if (added.length) done.push(`Now following: ${added.join(", ")}.`);
    if (addedOnLinkedIn.length) done.push(`Now following on LinkedIn only, since they have no careers page: ${addedOnLinkedIn.join(", ")}.`);
    if (already.length) done.push(`Already following: ${already.join(", ")}.`);
    if (interest.length) done.push(`No job list to follow at: ${interest.map((c) => c.name).join(", ")}. They only take a profile, so they are listed with that task.`);
    if (register.length) {
      done.push("Register your interest by hand, once, at these links. The Companies screen lists them and remembers which you did:");
      for (const line of register) done.push(`  ${line}`);
    }
    for (const c of notFollowed) done.push(`Not followed: ${c.name}, because ${c.reason}.`);
    const loaded = loadCompanies(ws.companies, "followed");
    if (loaded.ok) done.push(`You follow ${loaded.companies.length} ${loaded.companies.length === 1 ? "company" : "companies"} in all.`);
  }

  if (answers.profile) {
    const written: string[] = [];
    const same: string[] = [];
    const { files = {}, facts, sources = [] } = answers.profile;
    const problemsBefore = problems.length;
    const failedDrafts: Record<string, string> = {};
    const fromAnswers = { cvLocation: answers.cvLocation, careerGoals: answers.careerGoals };
    // Each file's text as written, with its template, whose own lines are never the user's claims.
    const texts = new Map<string, { text: string; template: string }>();
    // Every file the profile touches: the drafts listed, and, when facts are given, the files whose placeholders hold facts.
    const targets = new Map<string, string | null>();
    for (const [path, draft] of Object.entries(files)) {
      const listed = OVERLAY.paths.find((p) => p.toLowerCase() === path.replace(/\\/g, "/").toLowerCase());
      if (!listed) problems.push(`${path} is not a profile file (profile files: ${OVERLAY.paths.join(", ")})`);
      else targets.set(listed, draft);
    }
    if (facts) for (const path of FILLED_FROM_FACTS) if (!targets.has(path)) targets.set(path, null);

    for (const [listed, draft] of targets) {
      const from = draft === null ? null : resolve(repo, draft);
      const copy = join(repo, OVERLAY.root, listed);
      const template = readFileSync(join(repo, listed), "utf8");
      const eol = template.includes("\r\n") ? "\r\n" : "\n";
      // A finished setup removed its drafts once they were written: the private copy is the file now.
      if (from && !existsSync(from) && before.completedAt && existsSync(copy)) {
        same.push(listed);
        texts.set(listed, { text: readFileSync(copy, "utf8"), template });
        continue;
      }
      if (from && !existsSync(from)) {
        problems.push(`the draft for ${listed} is missing: ${rel(from)}`);
        failedDrafts[listed] = draft!;
        continue;
      }
      try {
        // The text the fields are filled into: the draft, else the private copy as it is, else the template.
        const base = from ? lf(readFileSync(from, "utf8")).replace(/\n/g, eol) : existsSync(copy) ? readFileSync(copy, "utf8") : template;
        // Once setup has finished, a section in the profile that a draft lacks was added since, not taken out by the user.
        const lost = from && before.completedAt && existsSync(copy) ? sectionsMissing(readFileSync(copy, "utf8"), base) : [];
        if (lost.length) {
          problems.push(`the draft for ${listed} leaves out ${lost.join(", ")}, which ${rel(copy)} has, so it was not written. Add it to the draft; if the user wants it gone, take it out of ${rel(copy)} first.`);
          failedDrafts[listed] = draft!;
          continue;
        }
        // A draft is the last word on its file, and so is the text once setup finishes: an optional section still all
        // placeholders then goes.
        const text = fillProfile(listed, base, facts ?? {}, fromAnswers, { final: !!from || finish || !!before.completedAt });
        texts.set(listed, { text, template });
        // With nothing to fill and no private copy there is nothing to keep private: the template is the file.
        if (!from && !existsSync(copy) && text === template) continue;
        (writeIfChanged(privateCopy(repo, listed), text) ? written : same).push(listed);
        const left = placeholdersIn(text);
        if (left.length) {
          const shown = left.slice(0, 6).join(", ");
          const more = left.length > 6 ? ` and ${left.length - 6} more` : "";
          done.push(`${listed} still has placeholders: ${shown}${more}.`);
        }
      } catch (err) {
        problems.push((err as Error).message);
        if (draft !== null) failedDrafts[listed] = draft;
      }
    }
    if (written.length) done.push(`Wrote your private profile files under ${OVERLAY.root}/: ${written.join(", ")}.`);
    if (same.length) done.push(`Unchanged profile files: ${same.join(", ")}.`);

    // Every name and number in the written profile must be in the text the profile was built from.
    if (texts.size) {
      // A finished setup removed the drafts its sources were in, and its profile was checked then: a later run (to change
      // one answer) has nothing to check it against, which is not a problem.
      const gone = sources.filter((s) => !existsSync(resolve(repo, s)));
      if (gone.length && before.completedAt) done.push(`Not checked against your CV text again: setup removed ${gone.join(", ")} when it finished.`);
      else for (const s of gone) problems.push(`the source text ${s} is missing, so the profile could not be checked against it`);
      const read = sources.filter((s) => !gone.includes(s)).map((s) => readFileSync(resolve(repo, s), "utf8"));
      if (!sources.length) done.push("No source text was listed in profile.sources, so nothing was checked against your CV. List the CV text and your own words there.");
      else if (read.length) {
        const flagged = [...texts].flatMap(([path, { text, template }]) => unsupported(text, read, facts?.confirmed, template).map((f) => ({ path, ...f })));
        if (!flagged.length) done.push("Checked the profile against your CV text: every name and number in it is there.");
        else {
          done.push(`Not found in your CV text (${flagged.length}). Fix the line or say it is true by adding the word to facts.confirmed:`);
          for (const f of flagged.slice(0, 12)) done.push(`  ${f.path} line ${f.line}: ${f.term} in "${f.text.slice(0, 100)}"`);
          if (flagged.length > 12) done.push(`  and ${flagged.length - 12} more.`);
        }
      }
    }
    // Converges: marks the tracked templates so git never commits personal data, and installs the commit hook.
    if (written.length || same.length) {
      const protect = run([PYTHON, join(import.meta.dir, "privacy.py"), "protect"], repo);
      if (protect.ok) done.push("Privacy protection is on: git will not commit your profile.");
      else problems.push(`privacy protection failed: ${protect.out}`);
    }
    if (problems.length > problemsBefore) left.profile = { ...answers.profile, files: failedDrafts };
  }

  const schedule = answers.schedule;
  const problemsBeforeSystem = problems.length;
  if (schedule) {
    const words = schedule === "off" ? "" : `${CADENCE_WORDS[schedule.cadence]} at ${schedule.time}, ${schedule.notify ? "with a notification when a new job fits" : "silently"}`;
    const args = ["schedule", schedule === "off" ? "remove" : "install", ...(repo === resolve(UI_DIR, "..") ? [] : ["--root", repo])];
    if (!system) done.push(schedule === "off" ? "Would remove the automatic checks (skipped: --no-system)." : `Would install automatic checks, ${words} (skipped: --no-system).`);
    else if (process.platform !== "win32") done.push("Automatic checks need Windows; none were set up.");
    else {
      const r = run([process.execPath, "run", ...args], UI_DIR);
      if (!r.ok) problems.push(`automatic checks: ${r.out}`);
      else if (schedule === "off") done.push("Automatic checks are off. Press Find new jobs in the app whenever you like.");
      else done.push(`Automatic checks: ${words}. ${r.out.split("\n").find((l) => l.includes("next run"))?.trim() ?? ""}`.trim());
      // Another copy of the app with its own schedule is never changed here, and the user is told so.
      if (r.ok) done.push(...r.out.split("\n").filter((l) => l.startsWith("Another copy of AI Job Search")).map((l) => l.trim()));
    }
  }

  // A step on this computer that failed keeps setup from finishing, so it is tried again until setup has finished.
  if (schedule && !before.completedAt && problems.length > problemsBeforeSystem) left.schedule = schedule;

  if (answers.shortcut !== undefined) {
    const verb = answers.shortcut ? "install" : "remove";
    if (!system) done.push(`Would ${answers.shortcut ? "create" : "remove"} the desktop shortcut (skipped: --no-system).`);
    else if (process.platform !== "win32") done.push("The desktop shortcut needs Windows; none was made.");
    else {
      const r = run(powershell("shortcut.ps1", [verb]), repo);
      (r.ok ? done : problems).push(r.out);
      if (!r.ok && !before.completedAt) left.shortcut = answers.shortcut;
    }
  }

  // The marker: answered ids in first-saved order, the language, answers the app cannot hold yet, and completion. A
  // scoring choice waiting for a sign-in is answered: setup can finish, and the choice is not asked again.
  const answered = [...before.answered, ...QUESTION_IDS.filter((id) => (id in answers || (id === "scoring" && scoringWaits)) && !before.answered.includes(id))];
  const pending: Obj = { ...before.pending, ...prefs.pending };
  if (isObject(prefs.raw.scoring) && "auto" in (prefs.raw.scoring as Obj)) delete pending.scheduledScoring;
  if (scoringWaits) {
    pending.scoring = chosen;
    if (isObject(prefs.raw.scoring)) pending.scoringWas = prefs.raw.scoring;
    else delete pending.scoringWas;
  } else if (answers.scoring !== undefined || overtaken) {
    delete pending.scoring;
    delete pending.scoringWas;
  }
  const missing = QUESTION_IDS.filter((id) => !answered.includes(id));
  if (finish && missing.length) problems.push(`setup is not complete: still to ask ${missing.join(", ")}`);
  // The companies left out stay on record for "What's new", minus any this answer follows or reports again.
  const said = answers.companies && new Set([...answers.companies.follow, ...answers.companies.notFollowed].map((c) => c.name));
  const notFollowed = answers.companies
    ? [...(before.notFollowed ?? []).filter((n) => !said!.has(n.name)), ...answers.companies.notFollowed.map(({ name, reason }) => ({ name, reason }))]
    : before.notFollowed;
  const marker: SetupMarker = {
    version: 1,
    answered,
    answersTaken: true,
    ...((answers.language ?? before.language) && { language: answers.language ?? before.language }),
    ...(Object.keys(pending).length && { pending }),
    ...(notFollowed && { notFollowed }),
    ...((before.completedAt || (finish && !missing.length && !problems.length)) && { completedAt: before.completedAt ?? new Date().toISOString() }),
  };
  writeIfChanged(path, json(marker));
  if (!marker.completedAt) {
    if (answers.profile?.facts || answers.profile?.sources) left.profile ??= { facts: answers.profile.facts, sources: answers.profile.sources };
    if (answers.cvLocation !== undefined) left.cvLocation = answers.cvLocation;
    if (answers.careerGoals) left.careerGoals = answers.careerGoals;
  }
  // The drafts were only the way into the private profile copies; once setup finishes cleanly they are leftovers.
  const drafts = join(repo, OVERLAY.root, "drafts");
  if (marker.completedAt && finish && !problems.length && existsSync(drafts)) {
    rmSync(drafts, { recursive: true, force: true });
    done.push(`Removed the drafts in ${rel(drafts)}/: your profile files are written.`);
  }
  if (marker.completedAt && finish) done.push("Setup is complete.");
  else if (!finish) done.push(missing.length ? `Still to ask: ${missing.join(", ")}.` : "Every question is answered; run again with --finish.");

  if (open && marker.completedAt) {
    if (!system) done.push("Would start the app and open the Inbox (skipped: --no-system).");
    else if (process.platform !== "win32") done.push("Start the app with: cd ui && bun run serve, then open http://localhost:5180");
    else {
      const r = run(powershell("start.ps1", marker.language ? ["-Lang", marker.language] : []), repo);
      (r.ok ? done : problems).push(r.out);
    }
  }
  return { done, problems, left };
}

// The "## " headings with something under them that `text` has and `draft` does not.
function sectionsMissing(text: string, draft: string): string[] {
  const parts = (t: string) => stripSetupComments(lf(t)).split(/^## /m).slice(1).map((p) => ({ title: p.split("\n")[0]!.trim(), body: p.split("\n").slice(1).join("\n") }));
  const kept = new Set(parts(draft).map((p) => p.title.toLowerCase()));
  return parts(text).filter((p) => p.body.trim() && !placeholdersIn(p.body).length && !kept.has(p.title.toLowerCase())).map((p) => p.title);
}

// Older versions left every answer in the file, so what it holds may be from any earlier run and cannot be told from an
// answer given now. Once, those answers are set aside, unread, for the agent to write the ones given now.
function setAsideOld(file: string, raw: Obj, ws: ReturnType<typeof workspace>): string[] {
  const path = markerPath(ws);
  const marker = readMarker(path);
  if (!marker || marker.answersTaken) return [];
  // While setup is under way, what fills the profile's placeholders stays.
  const fills = marker.completedAt ? [] : ["cvLocation", "careerGoals", "profile"];
  const old = marker.answered.filter((id) => id in raw && !fills.includes(id));
  if (old.length) {
    writeIfChanged(join(dirname(file), "setup-answers.old.json"), json(raw));
    const rest = Object.fromEntries(Object.entries(raw).filter(([id]) => !old.includes(id)));
    if (isObject(rest.profile) && marker.answered.includes("profile")) delete (rest.profile as Obj).files;
    writeIfChanged(file, json(rest));
  }
  writeIfChanged(path, json({ ...marker, answersTaken: true }));
  return old;
}

const USAGE = `usage: bun scripts/setup_apply.ts [--section <id>] [--answers <file>] [--root <dir>] [--finish] [--open] [--no-system]

Writes every file the app reads from the answers /setup collected (default <root>/profile/setup-answers.json), and takes
each answer out of that file once it is applied.
  --section    apply this one answer only (a question id, such as companies)
  --finish     mark setup complete; refused while a question is unanswered
  --open       then start the app and open the Inbox
  --no-system  skip the scheduled task, the shortcut and --open, and say what they would have done`;

async function main(): Promise<void> {
  const { values } = parseCli(USAGE, {
    options: {
      section: { type: "string" }, answers: { type: "string" }, root: { type: "string" }, finish: { type: "boolean", default: false },
      open: { type: "boolean", default: false }, "no-system": { type: "boolean", default: false },
    },
  });
  const repo = resolve(values.root ?? join(UI_DIR, ".."));
  const file = resolve(values.answers ?? join(repo, "profile", "setup-answers.json"));
  const ws = workspace(repo);
  const section = values.section as QuestionId | undefined;
  if (section !== undefined && !QUESTION_IDS.includes(section)) {
    console.error(`${section} is not a setup question (questions: ${QUESTION_IDS.join(", ")})`);
    process.exit(1);
  }
  let raw: unknown = {};
  // With every answer applied there is no file; before the first run, a missing one is a mistake.
  if (existsSync(file) || values.answers || !readMarker(markerPath(ws))) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch (err) {
      console.error(`cannot read the answers in ${file}: ${(err as Error).message}`);
      process.exit(1);
    }
  }
  const old = isObject(raw) ? setAsideOld(file, raw, ws) : [];
  if (old.length) {
    console.error(`Nothing was changed. ${file} held answers of an earlier setup (${old.join(", ")}), and the user may have changed those choices since. They are set aside in setup-answers.old.json. Write only what the user answered now into ${file}, then run this again.`);
    process.exit(1);
  }
  if (section && !(isObject(raw) && section in raw)) {
    console.error(`Nothing was changed: ${file} has no answer for "${section}".`);
    process.exit(1);
  }
  const parsed = parseAnswers(section ? { [section]: (raw as Obj)[section] } : raw);
  if (!parsed.ok) {
    console.error(`Nothing was written. Fix these answers in ${file}:\n${parsed.errors.map((e) => `  ${e}`).join("\n")}`);
    process.exit(1);
  }
  const report = await apply(repo, parsed.answers, { finish: values.finish, open: values.open, system: !values["no-system"], section });
  const waiting = { ...(section ? Object.fromEntries(Object.entries(raw as Obj).filter(([id]) => id !== section)) : {}), ...report.left };
  if (Object.keys(waiting).length) writeIfChanged(file, json(waiting));
  else rmSync(file, { force: true });
  for (const line of report.done) console.log(line);
  if (report.problems.length) {
    console.log(`Could not do everything:\n${report.problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
}

if (import.meta.main) await main();
