// bun scripts/setup_apply.ts [--answers <file>] [--root <dir>] [--finish] [--open] [--no-system]
//
// Writes every file the app reads from the answers /setup collected, so the agent never edits them by hand.
// The answers file (default <root>/profile/setup-answers.json) is one JSON object keyed by the question ids in
// setup_questions.ts; /setup adds each answer as it is given and runs this again. Every run converges: an answer
// already written changes nothing, and a second run with the same answers writes nothing.
//
//   preferences  profile/preferences.json, checked with the app's own parser before it is written
//   companies    profile/followed_companies.json; every company the user named is followed or reported by name
//   profile      the private profile copies under profile/ (the overlay's copies), from drafts the agent wrote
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
import { parseArgs } from "node:util";
import { followCompany, loadCompanies } from "../server/companies.ts";
import { getCompanySource, open as openStore, setCompanySource } from "../server/db/index.ts";
import { nameDoubt, type Discovery } from "../server/discover/discover.ts";
import { parsePreferences, PERIODS, type Period } from "../server/prefs.ts";
import { BROWSER_WINDOWS, CADENCES, EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, WORK_MODES } from "../server/choices.ts";
import { markerPath, readMarker, type SetupMarker } from "../server/setup_marker.ts";
import { workspace } from "../server/workspace.ts";
import { QUESTION_IDS, type QuestionId } from "./setup_questions.ts";

const UI_DIR = join(import.meta.dir, "..");
const OVERLAY = JSON.parse(readFileSync(join(import.meta.dir, "profile_overlay.json"), "utf8")) as { root: string; paths: string[] };

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export type Schedule = { cadence: string; time: string; notify: boolean };
// `named` is every company the user named; each follow or notFollowed entry may say which of those names it answers
// (`named`) when its own name differs, as "Saudi Telecom" is followed as stc.
// `found` is what setup_companies.ts's discovery found for a company it searched for, kept as it printed it.
export type Companies = {
  named: string[];
  follow: { name: string; careersUrl: string; named?: string; found?: Discovery }[];
  notFollowed: { name: string; reason: string; named?: string }[];
};
export type Answers = Partial<{
  language: "en" | "ar";
  beginner: boolean;
  profile: { files: Record<string, string> };
  roles: string[];
  experience: string[];
  graduatePrograms: boolean;
  tamheer: boolean;
  places: string[];
  workModes: string[];
  employmentTypes: string[];
  pay: { amount: number; currency: string; period: Period } | null;
  leaveOut: string[];
  linkedin: { enabled: boolean; followedCompanies?: boolean; locations?: string[] };
  companies: Companies;
  scoring: { runtime: string; model: string; effort: string | null } | null;
  scheduledScoring: { auto: boolean; perCheck?: number };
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
  return method && v.trail.every((s) => isObject(s) && typeof s.url === "string" && typeof s.depth === "number" && typeof s.result === "string");
};

// Each answer's shape, with what to write when it is wrong. The values themselves are checked again by the app's
// parser when they become preferences.
const CHECKS: Record<QuestionId, [(v: unknown) => boolean, string]> = {
  language: [(v) => v === "en" || v === "ar", '"en" or "ar"'],
  beginner: [(v) => typeof v === "boolean", "true or false"],
  profile: [(v) => isObject(v) && isObject(v.files) && Object.values(v.files).every((p) => typeof p === "string"),
    '{ "files": { "<profile file>": "<draft path>" } }, with {} when nothing changed'],
  roles: [strings, "a list of job titles"],
  experience: [listOf(EXPERIENCE_LEVELS), `a list of ${EXPERIENCE_LEVELS.join(", ")}`],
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
    && Array.isArray(v.follow) && v.follow.every((c) => isObject(c) && typeof c.name === "string" && typeof c.careersUrl === "string" && (c.found === undefined || isDiscovery(c.found)))
    && Array.isArray(v.notFollowed) && v.notFollowed.every((c) => isObject(c) && typeof c.name === "string" && typeof c.reason === "string"),
    '{ "named": [...], "follow": [{ "name", "careersUrl" }], "notFollowed": [{ "name", "reason" }] }'],
  scoring: [(v) => v === null || (isObject(v) && typeof v.runtime === "string" && typeof v.model === "string"),
    '{ "runtime": "claude", "model": "<as listed>", "effort": "<level>" | null }, or null for decide later'],
  scheduledScoring: [(v) => isObject(v) && typeof v.auto === "boolean" && (v.perCheck === undefined || Number.isInteger(v.perCheck)),
    '{ "auto": true, "perCheck": 24 }'],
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
    else if (!check[0](value)) errors.push(`${id} must be ${check[1]}, got ${JSON.stringify(value)}`);
  }
  const companies = raw.companies as Companies | undefined;
  if (!errors.length && companies) {
    const accounted = [...companies.follow, ...companies.notFollowed].flatMap((c) => [c.name, ...(c.named ? [c.named] : [])]);
    const lost = companies.named.filter((n) => !accounted.some((a) => sameName(a, n)));
    if (lost.length) errors.push(`companies: ${lost.join(", ")} ${lost.length === 1 ? "was" : "were"} named but is neither followed nor reported in notFollowed with a reason`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, answers: raw as Answers };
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
  if (a.graduatePrograms !== undefined) raw.graduatePrograms = a.graduatePrograms;
  if (a.tamheer !== undefined) raw.tamheer = a.tamheer;
  if (a.places) sub("locations").allowed = a.places;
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
    const { auto, perCheck } = a.scheduledScoring;
    if (isObject(raw.scoring)) {
      const s = raw.scoring as Obj;
      s.auto = auto;
      if (perCheck !== undefined) s.perCheck = perCheck;
      else delete s.perCheck;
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

const PYTHON = process.platform === "win32" ? "python" : "python3";
const powershell = (script: string, args: string[]) =>
  ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dir, script), ...args];

// The [PLACEHOLDER] tokens a profile text still holds. A token quoted in backticks is prose about a token, an option
// of a LaTeX command (\usepackage[T1]{fontenc}) is code, and so is one glued to a name ([MPM]AutoInstall=1).
export function placeholdersIn(text: string): string[] {
  return [...new Set(text.replace(/`[^`\n]*`/g, "").match(/(?<!\\[A-Za-z]+)\[[A-Z][A-Z0-9_]+\](?![A-Za-z0-9=])/g) ?? [])];
}

// The private copy of one overlay file, made the way the overlay hook makes it on first read (so its update base is
// recorded), then the draft written over it with the template's line endings.
function writeProfileFile(repo: string, path: string, draft: string): { changed: boolean; placeholders: string[] } {
  const event = JSON.stringify({ tool_name: "Read", tool_input: { file_path: join(repo, path) }, cwd: repo });
  const made = run([PYTHON, join(import.meta.dir, "profile_overlay.py"), "pretooluse"], repo, event, { CLAUDE_PROJECT_DIR: repo });
  const copy = join(repo, OVERLAY.root, path);
  if (!existsSync(copy)) throw new Error(`could not make the private copy of ${path}: ${made.out}`);
  const template = readFileSync(join(repo, path), "utf8");
  const eol = template.includes("\r\n") ? "\r\n" : "\n";
  const text = readFileSync(draft, "utf8").replace(/^﻿/, "").replace(/\r?\n/g, eol);
  return { changed: writeIfChanged(copy, text), placeholders: placeholdersIn(text) };
}

const CADENCE_WORDS: Record<string, string> = {
  weekdays: "Sunday to Thursday", daily: "every day", every_3_days: "every 3 days", weekly: "every Thursday, with a summary of the week",
};

export interface Report {
  done: string[];
  problems: string[];
}

export async function apply(
  repo: string,
  answers: Answers,
  { finish = false, open = false, system = true }: { finish?: boolean; open?: boolean; system?: boolean } = {},
): Promise<Report> {
  const ws = workspace(repo);
  const done: string[] = [];
  const problems: string[] = [];
  const rel = (p: string) => relative(repo, p).replace(/\\/g, "/");

  // Preferences first: the schedule installs from them.
  let current: Obj = {};
  if (existsSync(ws.prefs)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(ws.prefs, "utf8").replace(/^﻿/, ""));
      current = isObject(parsed) ? parsed : {};
    } catch (err) {
      return { done, problems: [`${rel(ws.prefs)} is not valid JSON (${(err as Error).message}); nothing was written`] };
    }
  }
  // An answer on scoring after checks given before any AI was chosen waits in the marker until one is.
  const path = markerPath(ws);
  const before: SetupMarker = readMarker(path) ?? { version: 1, answered: [] };
  const waiting = before.pending?.scheduledScoring as Answers["scheduledScoring"];
  const prefs = preferencesFrom(current, answers.scoring && !answers.scheduledScoring && waiting ? { ...answers, scheduledScoring: waiting } : answers);
  if (prefs.errors.length) return { done, problems: prefs.errors.map((e) => `preferences: ${e}; nothing was written`) };
  done.push(writeIfChanged(ws.prefs, json(prefs.raw)) ? `Saved your choices in ${rel(ws.prefs)}.` : `${rel(ws.prefs)} already holds these choices.`);
  if (prefs.pending.scheduledScoring) done.push("Your answer on scoring after each check applies once you choose an AI for scoring.");

  if (answers.companies) {
    const { follow, notFollowed } = answers.companies;
    const added: string[] = [];
    const already: string[] = [];
    // What discovery found is stored as the app's own follow stores it, so the first check reads the company the way
    // it was found and a doubt about whose site it is shows on the Companies screen. A link the user gave instead of
    // the one found has nothing found to store.
    const store = follow.some((c) => c.found) ? openStore(ws.db, repo) : null;
    try {
      for (const c of follow) {
        const r = followCompany(ws.companies, { name: c.name, careersUrl: c.careersUrl });
        if (!r.ok) problems.push(`could not follow ${c.name}: ${r.errors.join("; ")}`);
        else {
          (r.added ? added : already).push(c.name);
          const method = c.found?.method;
          const found = c.found && method && method.kind !== "none" && method.url === c.careersUrl ? c.found : null;
          if (store && found && (r.added || !getCompanySource(store, r.company.name))) {
            setCompanySource(store, r.company.name, { startUrl: c.careersUrl, method: found.method, trail: found.trail });
          }
          if (found && nameDoubt(found.trail)) done.push(`Not sure ${c.careersUrl} is ${c.name}'s careers page: the Companies screen says so until it is checked there.`);
        }
      }
    } finally {
      store?.db.close();
    }
    if (added.length) done.push(`Now following: ${added.join(", ")}.`);
    if (already.length) done.push(`Already following: ${already.join(", ")}.`);
    for (const c of notFollowed) done.push(`Not followed: ${c.name}, because ${c.reason}.`);
    const loaded = loadCompanies(ws.companies, "followed");
    if (loaded.ok) done.push(`You follow ${loaded.companies.length} ${loaded.companies.length === 1 ? "company" : "companies"} in all.`);
  }

  if (answers.profile) {
    const written: string[] = [];
    const same: string[] = [];
    for (const [path, draft] of Object.entries(answers.profile.files)) {
      const listed = OVERLAY.paths.find((p) => p.toLowerCase() === path.replace(/\\/g, "/").toLowerCase());
      const from = resolve(repo, draft);
      if (!listed) problems.push(`${path} is not a profile file (profile files: ${OVERLAY.paths.join(", ")})`);
      // A finished setup removed its drafts once they were written: the private copy is the file now.
      else if (!existsSync(from) && before.completedAt && existsSync(join(repo, OVERLAY.root, listed))) same.push(listed);
      else if (!existsSync(from)) problems.push(`the draft for ${listed} is missing: ${rel(from)}`);
      else {
        try {
          const r = writeProfileFile(repo, listed, from);
          (r.changed ? written : same).push(listed);
          if (r.placeholders.length) {
            const shown = r.placeholders.slice(0, 6).join(", ");
            const more = r.placeholders.length > 6 ? ` and ${r.placeholders.length - 6} more` : "";
            done.push(`${listed} still has placeholders: ${shown}${more}.`);
          }
        } catch (err) {
          problems.push((err as Error).message);
        }
      }
    }
    if (written.length) done.push(`Wrote your private profile files under ${OVERLAY.root}/: ${written.join(", ")}.`);
    if (same.length) done.push(`Unchanged profile files: ${same.join(", ")}.`);
    // Converges: marks the tracked templates so git never commits personal data, and installs the commit hook.
    if (written.length || same.length) {
      const protect = run([PYTHON, join(import.meta.dir, "privacy.py"), "protect"], repo);
      if (protect.ok) done.push("Privacy protection is on: git will not commit your profile.");
      else problems.push(`privacy protection failed: ${protect.out}`);
    }
  }

  const schedule = answers.schedule;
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
      if (r.ok) done.push(...r.out.split("\n").filter((l) => l.startsWith("Another copy of Job Search")).map((l) => l.trim()));
    }
  }

  if (answers.shortcut !== undefined) {
    const verb = answers.shortcut ? "install" : "remove";
    if (!system) done.push(`Would ${answers.shortcut ? "create" : "remove"} the desktop shortcut (skipped: --no-system).`);
    else if (process.platform !== "win32") done.push("The desktop shortcut needs Windows; none was made.");
    else {
      const r = run(powershell("shortcut.ps1", [verb]), repo);
      (r.ok ? done : problems).push(r.out);
    }
  }

  // The marker: answered ids in first-saved order, the language, answers the app cannot hold yet, and completion.
  const answered = [...before.answered, ...QUESTION_IDS.filter((id) => id in answers && !before.answered.includes(id))];
  const pending = { ...before.pending, ...prefs.pending };
  if (isObject(prefs.raw.scoring) && "auto" in (prefs.raw.scoring as Obj)) delete pending.scheduledScoring;
  const missing = QUESTION_IDS.filter((id) => !answered.includes(id));
  if (finish && missing.length) problems.push(`setup is not complete: still to ask ${missing.join(", ")}`);
  const marker: SetupMarker = {
    version: 1,
    answered,
    ...((answers.language ?? before.language) && { language: answers.language ?? before.language }),
    ...(Object.keys(pending).length && { pending }),
    ...((before.completedAt || (finish && !missing.length && !problems.length)) && { completedAt: before.completedAt ?? new Date().toISOString() }),
  };
  writeIfChanged(path, json(marker));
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
  return { done, problems };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      answers: { type: "string" }, root: { type: "string" }, finish: { type: "boolean", default: false },
      open: { type: "boolean", default: false }, "no-system": { type: "boolean", default: false },
    },
  });
  const repo = resolve(values.root ?? join(UI_DIR, ".."));
  const file = resolve(values.answers ?? join(repo, "profile", "setup-answers.json"));
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch (err) {
    console.error(`cannot read the answers in ${file}: ${(err as Error).message}`);
    process.exit(1);
  }
  const parsed = parseAnswers(raw);
  if (!parsed.ok) {
    console.error(`Nothing was written. Fix these answers in ${file}:\n${parsed.errors.map((e) => `  ${e}`).join("\n")}`);
    process.exit(1);
  }
  const report = await apply(repo, parsed.answers, { finish: values.finish, open: values.open, system: !values["no-system"] });
  for (const line of report.done) console.log(line);
  if (report.problems.length) {
    console.log(`Could not do everything:\n${report.problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
}

if (import.meta.main) await main();
