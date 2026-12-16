// A followed company as a refresh source. Discovery finds how to read it the
// first time and remembers that in the DB; every refresh reads it that way,
// and a refresh that needs attention runs discovery again from the start URL.
import type { Company } from "../companies.ts";
import { certainKey } from "../dedup.ts";
import { linkedinCompanyLists } from "../linkedin.ts";
import { getCompanySource, getJob, setCompanyDoors, setCompanySource, setPlaceFilter, setReadRung, sourceRuns, textAnswer, type CompanySource, type JobInput, type SourceRun, type Store } from "../db/index.ts";
import { fillPostings, placed, type NoPosting, type PostingFill } from "../fetch/fill.ts";
import type { ListRead } from "../fetch/list.ts";
import { unconfirmedError, type Outcome, type RobotsOverride, type Rung } from "../fetch/ladder.ts";
import { howOf, type ReadHow } from "../fetch/read.ts";
import { seenOut, type Lane, type Source, type SourceResult, type Window } from "../refresh.ts";
import { matchUrl, type SourceMethod } from "./ats.ts";
import { doorOf, isInterest, type Program } from "./doors.ts";
import { nameDoubt, nextStep, sameMethod, type DiscoverStart, type Discovery, type TrailStep } from "./discover.ts";
import { BLOCK_ERROR, needsVisibleError } from "./failure.ts";
import { judgedDoors } from "./judge.ts";

export type CompanyDeps = {
  // Both ladder uses get the company's robots override, null when it is off.
  discover(start: DiscoverStart, robotsOverride: RobotsOverride | null): Promise<Discovery>;
  // Discovery from the careers link through the hidden browser and up, for a list a plain request keeps reading as empty
  // (EMPTY_LOOKS); null when the read's time ran out before it ended. Left out when the person allows no browser.
  lookAgain?(careersUrl: string, robotsOverride: RobotsOverride | null): Promise<Discovery | null>;
  // Runs the ats-search CLI on the reader's careers URL.
  readReader(method: Extract<SourceMethod, { kind: "reader" }>, window: Window): Promise<SourceResult>;
  // Reads a job list page by page through the ladder, starting at the rung that worked last time (null: the cheapest).
  // `keepQuery`: the address carries a filter its next pages keep (fetch/list.ts).
  readList(url: string, robotsOverride: RobotsOverride | null, start: Rung | null, keepQuery?: boolean): Promise<ListRead>;
  // The person's places as a site's own place filter is asked for them (text.ts placeTerms). Left out or empty, a list
  // is read whole.
  placeTerms?: readonly string[];
  // Looks for a list's own filter for those places (fetch/place_filter.ts) and reads the filtered list with it; null
  // when the list offers none that holds.
  findPlaceFilter?(url: string, robotsOverride: RobotsOverride | null, start: Rung | null): Promise<{ url: string; place: string; list: ListRead } | null>;
  // The person's places, as the place rule judges a job against them (filters.ts placeVerdict). Left out or empty, every
  // place is in.
  allowed?: readonly string[];
  // The first filter on a list's postings: whether a title is worth opening the job's own page for (the title gate).
  // Left out, no job page is opened.
  worth?(title: string, door?: JobInput["door"]): boolean;
  // Reads one job's own page: its text, place and date, starting at the rung that read the company's list last (null:
  // the cheapest), or why it gave no posting.
  readPosting?(url: string, robotsOverride: RobotsOverride | null, start: Rung | null): Promise<PostingFill | NoPosting>;
  // The user's LinkedIn places: a company's LinkedIn jobs list is read in each of them, not worldwide.
  places?: readonly string[];
  // A kind of programme the person said no to: a door for it is never read.
  skip?(program: Program): boolean;
  // The company's jobs on LinkedIn in the person's places, read on every check beside its careers page (or alone, with
  // none): source_choice.ts. Left out when LinkedIn is off or not installed, and then the careers page is the only
  // source. Its requests wait their turn in LinkedIn's queue (linkedin.ts linkedinQueue).
  readLinkedIn?(company: string, window: Window): Promise<SourceResult>;
  // Given to the few companies a check chose to look at the ways to register interest on again (run.ts doorsDue):
  // discovery runs from the careers link after the read, and the doors it finds replace the stored ones. `keep`: a form
  // or mailbox the person skipped, kept when it is not found again (one marked done always is).
  lookDoors?: { keep(url: string): boolean };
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
      return { kind: "ok", postings: anchors.map((a): JobInput => ({ source, url: a.url, title: a.title, company, ...(a.place && { location: a.place }) })), how };
    case "captcha":
      return { kind: "error", message: `${BLOCK_ERROR.captcha}${out.url}; open it and solve it yourself`, how };
    case "needs_visible":
      return { kind: "error", message: needsVisibleError(out.url), how };
    case "robots_disallowed":
      return { kind: "error", message: `${BLOCK_ERROR.robots}${out.url}`, how };
    // Not a block: the page was not opened because robots.txt could not be loaded, and the next look asks again.
    case "robots_unconfirmed":
      return { kind: "error", message: unconfirmedError(out.reason), how };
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

// A list a plain request reads as a page that says it has no jobs is trusted as empty, and a page that fills its list
// with JavaScript may say just that to a plain request. After this many such reads in a row, the check's own read
// included, the list is looked for again once from the careers link through the hidden browser. Checks run once a day
// by default (schedule.ts), so it is a week of empty days, or three weeks on the every-three-days schedule: long enough
// that a bank with no openings costs one browser look a week at most, short enough that a list the plain request cannot
// see is found within a week. The look is recorded on its run (ReadHow.lookedAgain), and an empty streak that holds
// one is not looked at again: the next look waits for the list to give jobs and then go empty for as long again.
export const EMPTY_LOOKS = 7;

const emptyAtPlain = (r: SourceResult): boolean => r.kind === "ok" && r.postings.length === 0 && !!r.how?.empty && howOf(r.how)?.via === "plain";

// Whether the list is due its look: the runs before this one end in EMPTY_LOOKS - 1 empty plain reads, none looked again.
function dueLook(runs: readonly SourceRun[]): boolean {
  let streak = 0;
  for (const run of runs.toReversed()) {
    if (run.outcome === null) continue;
    if (run.outcome !== "ok" || run.fetched > 0 || !run.how?.empty || howOf(run.how)?.via !== "plain") break;
    if (run.how.lookedAgain) return false;
    if (++streak >= EMPTY_LOOKS - 1) return true;
  }
  return false;
}

// What an ats-search reader's read says about how it was read: no page, no rung.
const readerHow = (vendor: string): ReadHow => ({ reader: vendor, start: "plain", remembered: false, steps: [] });

// A company with no careers page is followed on LinkedIn alone: no discovery, no careers read. Its jobs are its LinkedIn
// jobs in the person's places, found by its LinkedIn page when that is stored, else by its name. Without LinkedIn (off
// in Settings, or not installed) it is not read, and the run says so, so the Companies row can say what to do. It asks
// no site of its own, so it waits in no lane: its time goes to waiting for LinkedIn's turns.
export const LINKEDIN_ONLY_OFF = "has no careers page and is read on LinkedIn only; LinkedIn is off or not installed";

const failed = (err: unknown): SourceResult => ({ kind: "error", message: err instanceof Error ? err.message : String(err) });

function linkedinOnlySource(company: Pick<Company, "name">, deps: CompanyDeps): Source {
  const name = sourceName(company.name);
  const how: ReadHow = { start: "plain", remembered: false, steps: [] };
  return {
    name,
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

  // The list asked for the person's places through its own filter: at the address found for these places, or looked
  // for when the places are new to it (once per set of places, so a change of places reaches it at its next look).
  // Null when the list is read whole: no places, or no filter that holds. `place` is the place the filter asks for.
  async function readInPlaces(source: CompanySource, url: string, start: Rung | null): Promise<{ list: ListRead; place: string } | null> {
    const terms = deps.placeTerms ?? [];
    if (terms.length === 0 || !deps.findPlaceFilter) return null;
    const key = terms.join("|");
    if (source.placeFilter?.for === key) {
      const known = source.placeFilter.found;
      return known && { list: await deps.readList(known.url, company.robotsOverride, start, true), place: known.place };
    }
    const found = await deps.findPlaceFilter(url, company.robotsOverride, start);
    setPlaceFilter(store, company.name, { for: key, found: found && { url: found.url, place: found.place } });
    return found;
  }

  // A check's look at the ways to register interest: discovery from the careers link, whose doors replace the stored
  // ones when it read the careers page and found the way to read the jobs that is stored. Anything else (the page down,
  // a new way to read it) leaves the doors as they are: changing the way to read is a rediscovery's work.
  async function lookDoors(before: CompanySource, keep: (url: string) => boolean): Promise<void> {
    const d = await deps.discover({ url: company.careersUrl }, company.robotsOverride).catch(() => null);
    if (!d || !d.trail.some((s) => s.depth === 0 && s.result === "ok") || !sameMethod(before.method, d.method)) return;
    setCompanyDoors(store, company.name, judgedDoors(d, before.doorVerdicts ?? {}), keep);
  }

  // The careers page's own jobs, as a source result. `kept` false: the source is a look again's, which may not be kept, so
  // its list is read whole and nothing of it is written to the stored source.
  async function readCareers(source: CompanySource, window: Window, kept = true): Promise<SourceResult> {
    const { method, trail, rung, doors = [] } = source;
    switch (method.kind) {
      case "reader": {
        const result = await deps.readReader(method, window);
        const how: ReadHow = { ...readerHow(method.vendor), ...(result.kind === "ok" && result.inPlaces && { places: "asked" as const }) };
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
        let asked: string | null = null;
        for (const url of lists) {
          const filtered = kept && lists.length === 1 ? await readInPlaces(source, url, found) : null;
          if (filtered) asked = filtered.place;
          const listed = filtered?.list ?? (await deps.readList(url, company.robotsOverride, found));
          // The rung that held the list is where the next read starts.
          if (listed.found && listed.found !== found) {
            found = listed.found;
            if (kept) setReadRung(store, company.name, found);
          }
          results.push(listPostings(name, company.name, filtered ? { ...listed, how: { ...listed.how, places: "asked" } } : listed));
        }
        const result = joinLists(lists, results);
        if (result.kind !== "ok") return result;
        const filled = await fill(result, found, asked !== null);
        // A job the filter returned is in the place it asked for, when its own page did not say where.
        return asked === null || filled.kind !== "ok" ? filled : { ...filled, postings: filled.postings.map((p) => (p.location ? p : { ...p, location: asked })) };
      }
      case "none":
        // No main list, but doors (doors.ts): the ones with jobs are read next, and a form or a mailbox is the person's
        // to do once by hand, which is no failure.
        if (doors.some((d) => d.how === "list" || isInterest(d))) return { kind: "ok", postings: [], how: { start: "plain", remembered: false, steps: [] } };
        return { kind: "error", message: nextStep(company.name, { method, trail }) };
    }
  }

  // The look EMPTY_LOOKS asks for. A way it finds that lists jobs replaces the stored one, its list read from then on at
  // the rung that held it; else the stored way stays and the run says the look found none. A look the read's time cut
  // short says nothing, so the next check looks again.
  async function lookAgain(stored: CompanySource, careers: SourceResult, window: Window): Promise<SourceResult> {
    const d = await deps.lookAgain!(company.careersUrl, company.robotsOverride);
    if (d === null) return careers;
    const none = { ...careers, how: { ...careers.how!, lookedAgain: { jobs: 0 } } };
    if (d.method.kind === "none") return none;
    const at = d.method.url;
    // The browser at least: from a plain request the page would say it is empty again.
    const rung = d.trail.findLast((s) => s.url === at && s.rung && s.rung !== "plain")?.rung ?? "headless";
    const read = await readCareers({ ...stored, method: d.method, trail: d.trail, rung, placeFilter: undefined }, window, false);
    if (read.kind !== "ok" || read.postings.length === 0) return none;
    setCompanySource(store, company.name, { startUrl: company.careersUrl, method: d.method, trail: d.trail });
    const held = read.how?.steps.find((s) => s.code === "found")?.rung ?? rung;
    if (held) setReadRung(store, company.name, held);
    return { ...read, how: { ...(read.how ?? readerHow(d.method.vendor ?? "")), lookedAgain: { jobs: read.postings.length } } };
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
    // A job on the main list and behind a door is the door's, with the place the main list gave it when the door gives none.
    const byUrl = new Map(result.postings.map((p) => [p.url, p]));
    for (const p of filled?.kind === "ok" ? filled.postings : more) {
      const main = byUrl.get(p.url)?.location;
      byUrl.set(p.url, !p.location && main ? { ...p, location: main } : p);
    }
    const postings = [...byUrl.values()];
    const said = [...(result.warnings ?? []), ...warnings];
    return { ...result, postings, ...(said.length ? { warnings: said } : {}) };
  }

  // A list gives a title, a link and sometimes a place. For the postings worth a look, the job's own page gives the
  // text, the place and the date, so the filters and the score judge the job on what it says; every other job has the
  // place its address or title names (fill.ts). A job already stored with its text is not opened again, and neither is
  // one whose page an earlier check read and found outside the person's places (refresh.ts seenOut). A row that names
  // a place outside them is still opened that once: its page may say the job is remote.
  // Its pages start at `rung`, the one the list needed: a site whose list needs the browser serves its job pages the
  // same way, and a plain request first would only come back empty.
  async function fill(result: Extract<SourceResult, { kind: "ok" }>, rung: Rung | null, inPlaces = false): Promise<SourceResult> {
    const { worth, readPosting, allowed = [] } = deps;
    if (result.postings.length === 0) return result;
    if (!worth || !readPosting) return { ...result, postings: result.postings.map(placed) };
    // A page that answered gone or blocked last time answers the same: it is not opened on every look.
    const known = (p: JobInput) => {
      const id = p.vendorKey ?? certainKey(p);
      const answer = textAnswer(store, id);
      return !!getJob(store, id)?.description || answer === "gone" || answer === "blocked" || seenOut(store, placed(p), allowed, inPlaces);
    };
    const { postings, report } = await fillPostings(result.postings, {
      worth, known, read: (url) => readPosting(url, company.robotsOverride, rung),
    });
    return { ...result, postings, ...(result.how && { how: { ...result.how, filled: report } }) };
  }

  // Both sources are read on every check (source_choice.ts): the careers page here, and, when LinkedIn may be read for
  // this company, its jobs there as the source's `linkedin` part, which waits its turn in LinkedIn's queue without
  // holding the careers page's lane or its time (refresh.ts joins the two).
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
      const careers = await readCareers(stored, window);
      let result: SourceResult;
      if (!deps.lookAgain || !emptyAtPlain(careers) || !dueLook(sourceRuns(store, name))) {
        result = await readDoors(stored, careers, window);
      } else {
        const looked = await lookAgain(stored, careers, window);
        stored = getCompanySource(store, company.name)!;
        result = await readDoors(stored, looked, window);
      }
      // A read that failed is looked at again by rediscovery, which finds the doors too.
      if (deps.lookDoors && !discovered && result.kind === "ok") await lookDoors(stored, deps.lookDoors.keep);
      return result;
    },
    ...(deps.readLinkedIn && !company.linkedinOff && {
      linkedin: (window: Window) => deps.readLinkedIn!(company.name, window).catch(failed),
    }),
    async rediscover() {
      if (discovered) return false;
      return find(getCompanySource(store, company.name));
    },
  };
}
