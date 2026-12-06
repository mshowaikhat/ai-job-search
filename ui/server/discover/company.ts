// A followed company as a refresh source. Discovery finds how to read it the
// first time and remembers that in the DB; every refresh reads it that way,
// and a refresh that needs attention runs discovery again from the start URL.
import type { Company } from "../companies.ts";
import { certainKey } from "../dedup.ts";
import { linkedinCompanyLists } from "../linkedin.ts";
import { getCompanySource, getJob, setCompanySource, setReadRung, type CompanySource, type JobInput, type Store } from "../db/index.ts";
import { fillPostings, type PostingFill } from "../fetch/fill.ts";
import type { ListRead } from "../fetch/list.ts";
import type { Outcome, RobotsOverride, Rung } from "../fetch/ladder.ts";
import type { ReadHow } from "../fetch/read.ts";
import type { Lane, Source, SourceResult, Window } from "../refresh.ts";
import { matchUrl, type SourceMethod } from "./ats.ts";
import { doorOf, isInterest, type Program } from "./doors.ts";
import { nameDoubt, nextStep, sameMethod, type DiscoverStart, type Discovery, type TrailStep } from "./discover.ts";
import { BLOCK_ERROR, needsVisibleError } from "./failure.ts";
import { judgedDoors } from "./judge.ts";

export type CompanyDeps = {
  // Both ladder uses get the company's robots override, null when it is off.
  discover(start: DiscoverStart, robotsOverride: RobotsOverride | null): Promise<Discovery>;
  // Runs the ats-search CLI on the reader's careers URL.
  readReader(method: Extract<SourceMethod, { kind: "reader" }>, window: Window): Promise<SourceResult>;
  // Reads a job list page by page through the ladder, starting at the rung that worked last time (null: the cheapest).
  readList(url: string, robotsOverride: RobotsOverride | null, start: Rung | null): Promise<ListRead>;
  // The first filter on a list's postings: whether a title is worth opening the job's own page for (the title gate).
  // Left out, no job page is opened.
  worth?(title: string, door?: JobInput["door"]): boolean;
  // Reads one job's own page: its text, place and date, starting at the rung that read the company's list last (null:
  // the cheapest). Null when it cannot be read.
  readPosting?(url: string, robotsOverride: RobotsOverride | null, start: Rung | null): Promise<PostingFill | null>;
  // The user's LinkedIn places: a company's LinkedIn jobs list is read in each of them, not worldwide.
  places?: readonly string[];
  // A kind of programme the person said no to: a door for it is never read.
  skip?(program: Program): boolean;
  // The company's jobs on LinkedIn in the person's places, read on every check beside its careers page (or alone, with
  // none): source_choice.ts. Left out when LinkedIn is off or not installed, and then the careers page is the only
  // source. It spaces its own requests from the check's others (linkedin.ts paced).
  readLinkedIn?(company: string, window: Window): Promise<SourceResult>;
};

// A followed company's source is named for it: `company:<name>`.
export const COMPANY_SOURCE = "company:";
export const sourceName = (company: string) => `${COMPANY_SOURCE}${company}`;

// The ways a careers page turns the app away, as distinct from a page that is down: its robots.txt asks automated
// tools to stay out, it wants a person to pass a check, or it refuses the request. The Companies screen words each.
export type Block = "robots" | "captcha" | "needs_visible" | "refused";
type Blocking = Extract<Outcome["kind"], "robots_disallowed" | "captcha" | "needs_visible" | "blocked">;
const BLOCK: Record<Blocking, Block> = { robots_disallowed: "robots", captcha: "captcha", needs_visible: "needs_visible", blocked: "refused" };
// Why a stored run's error says the page turned the app away, or null when it failed some other way.
export function blockOf(error: string): Block | null {
  return (Object.keys(BLOCK_ERROR) as Block[]).find((b) => error.startsWith(BLOCK_ERROR[b])) ?? null;
}

// The same for a discovery that found no job list: the last page on its way that turned the app away, if one did.
// A careers link that itself answered is not blocked: an address discovery tried from it (a search form's action, say)
// that robots.txt disallows or the site refused is a guess that failed, not the careers page. A captcha always counts:
// the page it guards exists, and a person can pass it. So does a page that needs a window the person can see.
export function blockOfTrail(trail: readonly TrailStep[]): Block | null {
  const step = trail.findLast((s) => s.result in BLOCK);
  if (!step) return null;
  const startAnswered = trail.some((s) => s.depth === 0 && s.result === "ok");
  return startAnswered && step.result !== "captcha" && step.result !== "needs_visible" ? null : BLOCK[step.result as Blocking];
}

function listPostings(source: string, company: string, { outcome: out, anchors, how }: ListRead): SourceResult {
  switch (out.kind) {
    case "ok":
      return { kind: "ok", postings: anchors.map((a): JobInput => ({ source, url: a.url, title: a.title, company })), how };
    case "captcha":
      return { kind: "error", message: `${BLOCK_ERROR.captcha}${out.url}; open it and solve it yourself`, how };
    case "needs_visible":
      return { kind: "error", message: needsVisibleError(out.url), how };
    case "robots_disallowed":
      return { kind: "error", message: `${BLOCK_ERROR.robots}${out.url}`, how };
    case "blocked":
      return { kind: "error", message: `${BLOCK_ERROR.refused}${out.rung} rung (${out.reason}${out.status ? ` ${out.status}` : ""})`, how };
    case "error":
      return { kind: "error", message: out.message, how };
  }
}

// The lists of one company read in several places as one result: a place that cannot be read is a warning when another
// can, with none read it is the first one's error, and a posting in two places is one.
function joinLists(lists: readonly string[], results: readonly SourceResult[]): SourceResult {
  if (results.length === 1) return results[0]!;
  const ok = results.filter((r): r is Extract<SourceResult, { kind: "ok" }> => r.kind === "ok");
  if (ok.length === 0) return results[0]!;
  const postings = [...new Map(ok.flatMap((r) => r.postings).map((p) => [p.url, p])).values()];
  const warnings = results.flatMap((r, i) => (r.kind === "error" ? [`${lists[i]}: ${r.message}`] : []));
  const how = ok[0]!.how && { ...ok[0]!.how, pages: ok.reduce((n, r) => n + (r.how?.pages ?? 0), 0) };
  return { kind: "ok", postings, ...(warnings.length ? { warnings } : {}), ...(how && { how }) };
}

// What an ats-search reader's read says about how it was read: no page, no rung.
const readerHow = (vendor: string): ReadHow => ({ reader: vendor, start: "plain", remembered: false, steps: [] });

// A company with no careers page is followed on LinkedIn alone: no discovery, no careers read. Its jobs are its LinkedIn
// jobs in the person's places, found by its LinkedIn page when that is stored, else by its name. Without LinkedIn (off
// in Settings, or not installed) it is not read, and the run says so, so the Companies row can say what to do.
export const LINKEDIN_ONLY_OFF = "has no careers page and is read on LinkedIn only; LinkedIn is off or not installed";

const failed = (err: unknown): SourceResult => ({ kind: "error", message: err instanceof Error ? err.message : String(err) });

function linkedinOnlySource(company: Pick<Company, "name">, deps: CompanyDeps): Source {
  const name = sourceName(company.name);
  const how: ReadHow = { start: "plain", remembered: false, steps: [] };
  return {
    name,
    lane: { kind: "light", host: null },
    async run(window) {
      if (!deps.readLinkedIn) return { kind: "error", message: `${company.name} ${LINKEDIN_ONLY_OFF}`, how };
      const result = await deps.readLinkedIn(company.name, window).catch(failed);
      if (result.kind === "error") return { ...result, how };
      // Its jobs are the company's own, so they count under it on the Companies screen (matchingJobs reads the source).
      const postings = result.postings.map((p) => ({ ...p, source: name }));
      // LinkedIn listing nothing for the company is a list with nothing on it, not a source gone wrong.
      return { ...result, postings, how: postings.length === 0 ? { ...how, empty: true } : how };
    },
  };
}

export function followedSource(store: Store, company: Pick<Company, "name" | "careersUrl" | "robotsOverride" | "linkedinOff">, deps: CompanyDeps): Source {
  return company.careersUrl === null ? linkedinOnlySource(company, deps) : pageSource(store, { ...company, careersUrl: company.careersUrl }, deps);
}

// The lane a company's check waits in, by what last worked for it: a job system's reader, or a list a plain request
// read, goes in the light lane; a list the browser read, or one never read yet, in the browser lane. A careers link not
// looked at yet is the browser's too, since finding its list may take the browser.
export function laneOf(careersUrl: string, stored: CompanySource | null): Lane {
  if (!stored || stored.startUrl !== careersUrl) return { kind: "browser", host: new URL(careersUrl).host };
  const { method, rung } = stored;
  const host = new URL(method.kind === "none" ? careersUrl : method.url).host;
  return { kind: method.kind === "list" && rung !== "plain" ? "browser" : "light", host };
}

function pageSource(store: Store, company: Pick<Company, "name" | "robotsOverride" | "linkedinOff"> & { careersUrl: string }, deps: CompanyDeps): Source {
  const name = sourceName(company.name);
  // Discovery runs at most once per refresh of this company.
  let discovered = false;

  // A `none` never replaces a way that worked: the site may only be down. A doubt about whose site the link is stays
  // with the link: looking again from it does not settle that.
  async function find(before: CompanySource | null): Promise<boolean> {
    discovered = true;
    const previous = before?.method ?? null;
    const d = await deps.discover({ url: company.careersUrl }, company.robotsOverride);
    if (previous && previous.kind !== "none" && d.method.kind === "none") return false;
    const doubt = before?.startUrl === company.careersUrl && nameDoubt(before.trail) ? before.trail[0]! : null;
    // The AI is asked only at follow time: a check reads its stored verdicts, and a door they do not cover is none.
    const doors = judgedDoors(d, getCompanySource(store, company.name)?.doorVerdicts ?? {});
    setCompanySource(store, company.name, { startUrl: company.careersUrl, method: d.method, trail: doubt ? [doubt, ...d.trail] : d.trail, doors });
    return !previous || !sameMethod(previous, d.method);
  }

  // The careers page's own jobs, as a source result.
  async function readCareers({ method, trail, rung, doors = [] }: CompanySource, window: Window): Promise<SourceResult> {
    switch (method.kind) {
      case "reader": {
        const how = readerHow(method.vendor);
        const result = await deps.readReader(method, window);
        if (result.kind === "error") return { ...result, how };
        // One board: a board the CLI could not read is this source's error, not a warning.
        if (result.postings.length === 0 && result.warnings?.length) return { kind: "error", message: result.warnings.join("; "), how };
        return { ...result, how, postings: result.postings.map((p) => ({ ...p, source: name, company: company.name })) };
      }
      case "list": {
        // A LinkedIn company list is worldwide: it is read once in each of the user's places instead.
        const lists = linkedinCompanyLists(method.url, deps.places ?? []) ?? [method.url];
        const results: SourceResult[] = [];
        let found = rung;
        for (const url of lists) {
          const listed = await deps.readList(url, company.robotsOverride, found);
          // The rung that held the list is where the next read starts.
          if (listed.found && listed.found !== found) {
            found = listed.found;
            setReadRung(store, company.name, found);
          }
          results.push(listPostings(name, company.name, listed));
        }
        const result = joinLists(lists, results);
        return result.kind === "ok" ? fill(result, found) : result;
      }
      case "none":
        // No main list, but doors (doors.ts): the ones with jobs are read next, and a form or a mailbox is the person's
        // to do once by hand, which is no failure.
        if (doors.some((d) => d.how === "list" || isInterest(d))) return { kind: "ok", postings: [], how: { start: "plain", remembered: false, steps: [] } };
        return { kind: "error", message: nextStep(company.name, { method, trail }) };
    }
  }

  // The jobs behind the other doors with a list, an internship or a graduate programme among them, join the main list.
  // A job from such a door carries the door (`door`), so the Programs filter, the person's yes or no for that kind and
  // the internship judgement read it; its title stays as the posting wrote it. A door the person said no to is not
  // read. One that cannot be read is a warning.
  async function readDoors({ method, doors = [] }: CompanySource, result: SourceResult, window: Window): Promise<SourceResult> {
    if (result.kind !== "ok") return result;
    const main = method.kind === "none" ? null : method.url;
    const lists = doors.filter((d) => d.how === "list" && d.url !== main && !deps.skip?.(d.program));
    if (lists.length === 0) return result;
    // The rung the company's own list needed just now: its other pages are most likely the same site's.
    const rung = getCompanySource(store, company.name)?.rung ?? null;
    const more: JobInput[] = [];
    const warnings: string[] = [];
    for (const door of lists) {
      const reader = matchUrl(door.url);
      const read = reader?.kind === "reader" ? await deps.readReader(reader, window) : listPostings(name, company.name, await deps.readList(door.url, company.robotsOverride, rung));
      if (read.kind === "error") warnings.push(`${door.label}: ${read.message}`);
      else more.push(...read.postings.map((p) => ({ ...p, source: name, company: company.name, door: doorOf(door.program) })));
    }
    const filled = more.length ? await fill({ kind: "ok", postings: more }, rung) : null;
    const postings = [...new Map([...result.postings, ...(filled?.kind === "ok" ? filled.postings : more)].map((p) => [p.url, p])).values()];
    const said = [...(result.warnings ?? []), ...warnings];
    return { ...result, postings, ...(said.length ? { warnings: said } : {}) };
  }

  // A list gives a title and a link. For the postings worth a look, the job's own page gives the text, the place and
  // the date, so the filters and the score judge the job on what it says. A job already stored with its text is left.
  // Its pages start at `rung`, the one the list needed: a site whose list needs the browser serves its job pages the
  // same way, and a plain request first would only come back empty.
  async function fill(result: Extract<SourceResult, { kind: "ok" }>, rung: Rung | null): Promise<SourceResult> {
    const { worth, readPosting } = deps;
    if (!worth || !readPosting || result.postings.length === 0) return result;
    const stored = (p: JobInput) => !!getJob(store, p.vendorKey ?? certainKey(p))?.description;
    const { postings, report } = await fillPostings(result.postings, {
      worth, known: stored, read: (url) => readPosting(url, company.robotsOverride, rung),
    });
    return { ...result, postings, ...(result.how && { how: { ...result.how, filled: report } }) };
  }

  // Both sources are read on every check (source_choice.ts): the careers page and, when LinkedIn may be read for this
  // company, its jobs there, side by side. The results are joined. A LinkedIn failure or block never hides what the careers
  // page listed: it is said on the run (`how.linkedin.error`), and the row reports it. The other way round, a careers
  // page that failed or listed nothing leaves the LinkedIn jobs, and the run says what the page said. `read` is the
  // careers page's own count, so the company still shows as a page that gave nothing when it did.
  // LinkedIn is asked as the careers page starts, so its turn in LinkedIn's pace comes while the page loads.
  async function read(source: CompanySource, window: Window): Promise<SourceResult> {
    const asked = deps.readLinkedIn && !company.linkedinOff ? deps.readLinkedIn(company.name, window).catch(failed) : null;
    const careers = await readDoors(source, await readCareers(source, window), window);
    if (!asked) return careers;
    const how: ReadHow = careers.how ?? { start: "plain", remembered: false, steps: [] };
    const linkedin = await asked;
    const said = (found: number, error: string | null): ReadHow => ({ ...how, linkedin: { careers: careers.kind === "error" ? careers.message : null, found, error } });
    if (linkedin.kind === "error") return { ...careers, how: said(0, linkedin.message) };
    if (careers.kind === "error") {
      // A page that failed, with nothing from LinkedIn either, is still the page's failure.
      if (linkedin.postings.length === 0) return { ...careers, how: said(0, null) };
      return { kind: "ok", postings: linkedin.postings, read: 0, warnings: linkedin.warnings, how: said(linkedin.postings.length, null) };
    }
    const postings = [...new Map([...careers.postings, ...linkedin.postings].map((p) => [p.url, p])).values()];
    const warnings = [...(careers.warnings ?? []), ...(linkedin.warnings ?? [])];
    return { kind: "ok", postings, read: careers.read ?? careers.postings.length, ...(warnings.length ? { warnings } : {}), how: said(linkedin.postings.length, null) };
  }

  return {
    name,
    lane: laneOf(company.careersUrl, getCompanySource(store, company.name)),
    async run(window) {
      discovered = false;
      let stored = getCompanySource(store, company.name);
      if (!stored || stored.startUrl !== company.careersUrl) {
        await find(null);
        stored = getCompanySource(store, company.name)!;
      }
      return read(stored, window);
    },
    async rediscover() {
      if (discovered) return false;
      return find(getCompanySource(store, company.name));
    },
  };
}
