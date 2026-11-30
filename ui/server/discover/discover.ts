// Careers discovery: from a company's home or careers page, follow the links a
// person would ("Careers", "Search jobs", "وظائف") until a page holds a job list
// or a link lands on an ATS with a reader. No AI. Breadth-first, best links
// first, within a small depth and page budget, on the company's own site and
// known ATS hosts only. robots.txt gates the browser rungs, and a captcha ends
// the search with the page handed back to the user.
import { jobLinks, visibleText } from "../fetch/detect.ts";
import { attempt, checkRobots, robotsOnce, RUNG_ORDER, USER_AGENT, type Outcome, type RobotsOverride, type Rung, type Runner } from "../fetch/ladder.ts";
import { countReader, isAtsHost, listPage, matchPage, matchUrl, type Method, type ReaderCount, type SourceMethod } from "./ats.ts";

// One page or link discovery looked at. `matched`: a link recognised as an ATS
// without being opened. `jobLinks` counts links to single postings on the page.
export type TrailStep = {
  url: string;
  depth: number;
  result: Outcome["kind"] | "matched" | "search";
  rung?: Rung;
  jobLinks?: number;
  note?: string;
};

export type Discovery = { method: Method; trail: TrailStep[] };

export type DiscoverStart = { url: string } | { name: string };

export type DiscoverOptions = {
  runner: Runner;
  maxRung: "plain" | "headless" | "visible";
  profileDir?: string;
  sessionPrefix?: string;
  // The followed company's robots override, for the browser rungs.
  robotsOverride?: RobotsOverride;
  maxDepth?: number;
  maxPages?: number;
  // Seeds for a company known only by name: result URLs for a query, best first.
  search?: (query: string) => Promise<string[]>;
  // How many postings a reader lists; a reader that lists none is kept only
  // when no job list turns up.
  count?: (method: Extract<SourceMethod, { kind: "reader" }>) => Promise<ReaderCount>;
};

export const MAX_DEPTH = 3;
export const MAX_PAGES = 8;
const MAX_SEEDS = 3;

// Link wording a person follows to reach the jobs, strongest first. Scored on
// the link's text and on its URL path.
const TERMS: readonly [RegExp, number][] = [
  [/search jobs|job search|find (?:a )?jobs?|(?:view|see|browse) (?:all )?(?:jobs|openings|opportunities|vacancies|positions)|open (?:positions|roles)|current (?:openings|opportunities|vacancies)|all jobs|job openings|البحث عن وظ|الوظائف المتاحة|الوظائف الشاغرة|الفرص الوظيفية|ابحث عن وظيفة/i, 4],
  [/\bjobs?\b|vacanc|openings?\b|opportunit|\bapply\b|positions|وظائف|وظيفة|التوظيف|قدم الآن|تقدم/i, 2],
  [/career|join us|join our team|work with us|انضم|المهن|الوظائف/i, 1],
];
const PATH_TERMS = /search|jobs?\b|vacanc|opening|opportunit|career|apply|recruit/i;
const LIST_URL = /search|jobs|vacanc|opening|opportunit|results/i;
const SKIP = /^(?:mailto|tel|javascript):|\.(?:pdf|jpe?g|png|gif|svg|webp|mp4|zip|docx?)(?:[?#]|$)/i;
const ATS_BONUS = 5;

export type Candidate = { url: string; score: number };

// The company's site: the host without its first label when that leaves a
// registrable name (careers.saudia.com -> saudia.com, stcbank.com.sa stays).
export function siteOf(host: string): string {
  const labels = host.toLowerCase().replace(/^www\./, "").split(".");
  const secondLevel = labels.length >= 3 && labels.at(-1)!.length === 2 && /^(?:com|net|org|gov|edu|co|ac|med|sch)$/.test(labels.at(-2)!);
  return labels.slice(secondLevel ? -3 : -2).join(".");
}

function absolute(href: string, base: string): URL | null {
  if (SKIP.test(href)) return null;
  try {
    const u = new URL(href.replace(/&amp;/g, "&"), base);
    u.hash = "";
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

function score(text: string, url: URL): number {
  const byText = TERMS.find(([re]) => re.test(text))?.[1] ?? 0;
  const byPath = PATH_TERMS.test(decodeURIComponent(url.pathname + url.search)) ? 1 : 0;
  return byText + byPath + (isAtsHost(url.hostname) ? ATS_BONUS : 0);
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];

// Links, buttons that carry a URL, and GET search forms that look like a way to
// the jobs, best first. Links off the company's sites and known ATS hosts drop out.
export function candidates(html: string, pageUrl: string, sites: ReadonlySet<string>): Candidate[] {
  const best = new Map<string, number>();
  const add = (href: string | undefined, text: string) => {
    const u = href ? absolute(href, pageUrl) : null;
    if (!u || !(sites.has(siteOf(u.hostname)) || isAtsHost(u.hostname))) return;
    const s = score(text, u);
    if (s > 0 && s > (best.get(u.href) ?? 0)) best.set(u.href, s);
  };
  for (const [, tag, inner] of html.matchAll(/<(a\b[^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    add(attr(tag!, "href"), `${visibleText(inner!)} ${attr(tag!, "aria-label") ?? ""} ${attr(tag!, "title") ?? ""}`);
  }
  for (const [, tag, inner] of html.matchAll(/<(button\b[^>]*)>([\s\S]*?)<\/button\s*>/gi)) {
    const href = attr(tag!, "data-href") ?? attr(tag!, "data-url") ?? /location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/.exec(tag!)?.[1];
    add(href, `${visibleText(inner!)} ${attr(tag!, "aria-label") ?? ""}`);
  }
  for (const [, tag] of html.matchAll(/<(form\b[^>]*)>/gi)) {
    if ((attr(tag!, "method") ?? "get").toLowerCase() === "get") add(attr(tag!, "action"), "search jobs");
  }
  // An app often keeps its Apply link in a script's JSON until it hydrates
  // (roshn.sa's button is href="#" in the served page), so a board URL that a
  // reader detects counts anywhere in the source. Other ATS URLs there are
  // usually sign-in or asset links (career-sa20.hr.cloud.sap on SuccessFactors sites).
  for (const [raw] of html.matchAll(/https?:(?:\\?\/){2}(?:[^\s"'<>\\]|\\\/)+/g)) {
    const url = raw.replace(/\\\//g, "/");
    if (matchUrl(url)?.kind === "reader") add(url, "");
  }
  return [...best].map(([url, s]) => ({ url, score: s })).sort((a, b) => b.score - a.score);
}

type Ok = Extract<Outcome, { kind: "ok" }>;

// Climbs the ladder like `climb`, under this run's session names. A page that
// loads but offers nothing to follow may be an app shell whose links render
// only in a browser, so it climbs on, and is kept if no rung does better.
async function render(url: string, opts: DiscoverOptions, worthFollowing: (page: Ok) => boolean): Promise<Outcome> {
  const ctx = {
    runner: opts.runner,
    profileDir: opts.profileDir,
    sessionPrefix: opts.sessionPrefix,
    robots: robotsOnce(url, opts.runner),
    robotsOverride: opts.robotsOverride,
  };
  let best: Outcome | undefined;
  for (const rung of RUNG_ORDER.slice(0, RUNG_ORDER.indexOf(opts.maxRung) + 1)) {
    const out = await attempt(rung, url, ctx);
    if (out.kind === "ok" && worthFollowing(out)) return out;
    if (best?.kind !== "ok") best = out;
    if (out.kind === "captcha" || out.kind === "robots_disallowed") break;
  }
  return best!;
}

type Queued = { url: string; depth: number; score: number };

export async function discover(start: DiscoverStart, opts: DiscoverOptions): Promise<Discovery> {
  const maxDepth = opts.maxDepth ?? MAX_DEPTH;
  const maxPages = opts.maxPages ?? MAX_PAGES;
  const count = opts.count ?? countReader;
  const trail: TrailStep[] = [];

  let seeds: string[];
  if ("url" in start) seeds = [start.url];
  else {
    const query = `${start.name} careers`;
    seeds = (await (opts.search ?? ((q) => webSearch(q, opts.runner)))(query)).slice(0, MAX_SEEDS);
    trail.push({ url: query, depth: 0, result: "search", note: seeds.length ? `${seeds.length} results` : "no results; give the careers URL" });
  }
  const sites = new Set(seeds.flatMap((s) => (URL.canParse(s) ? [siteOf(new URL(s).hostname)] : [])));

  const seen = new Set<string>();
  const queue: Queued[] = [];
  const enqueue = (q: Queued) => {
    if (seen.has(q.url)) return;
    seen.add(q.url);
    queue.push(q);
    queue.sort((a, b) => a.depth - b.depth || b.score - a.score);
  };

  // An empty reader is held back: the board may be empty today, or the reader
  // may not read this site's layout, in which case a job list wins. Its own
  // list page goes to the front of the next level.
  let emptyReader: SourceMethod | undefined;
  const settle = async (method: SourceMethod, step: TrailStep): Promise<boolean> => {
    if (method.kind === "list") return true;
    const n = await count(method);
    step.note = [step.note, n.kind === "ok" ? `${method.vendor} reader lists ${n.count}` : `${method.vendor} reader: ${n.message}`]
      .filter(Boolean).join("; ");
    if (n.kind === "ok" && n.count > 0) return true;
    emptyReader ??= method;
    const page = listPage(method);
    if (page) enqueue({ url: page, depth: step.depth + 1, score: Number.MAX_SAFE_INTEGER });
    return false;
  };

  for (const url of seeds) {
    const m = matchUrl(url);
    if (m) {
      const step: TrailStep = { url, depth: 0, result: "matched", note: m.vendor ?? undefined };
      trail.push(step);
      if (await settle(m, step)) return { method: m, trail };
    }
    enqueue({ url, depth: 0, score: 0 });
  }

  let pages = 0;
  while (queue.length && pages < maxPages) {
    const { url, depth } = queue.shift()!;
    pages++;
    // A page whose URL promises a list but shows no postings may fill them in
    // with JavaScript, so it climbs on too.
    const out = await render(url, opts, (p) =>
      jobLinks(p.html, p.finalUrl).size > 0 || (!LIST_URL.test(new URL(p.finalUrl).pathname) && candidates(p.html, p.finalUrl, sites).length > 0));
    if (out.kind !== "ok") {
      trail.push({ url, depth, result: out.kind, ...("rung" in out ? { rung: out.rung } : {}), note: note(out) });
      if (out.kind === "captcha") return { method: { kind: "none" }, trail };
      continue;
    }
    const finalUrl = out.finalUrl || url;
    if (depth === 0) sites.add(siteOf(new URL(finalUrl).hostname));
    const links = jobLinks(out.html, finalUrl).size;
    const step: TrailStep = { url, depth, result: "ok", rung: out.rung, jobLinks: links, ...(finalUrl !== url ? { note: `landed on ${finalUrl}` } : {}) };
    trail.push(step);

    const here = matchUrl(finalUrl) ?? matchPage(out.html, finalUrl);
    if (here && !(emptyReader && sameMethod(here, emptyReader)) && (await settle(here, step))) return { method: here, trail };
    // One posting link makes a list only on a page whose URL says it is one:
    // elsewhere a lone match is usually an Apply button or a language switch.
    if (links >= (LIST_URL.test(new URL(finalUrl).pathname) ? 1 : 2)) {
      return { method: { kind: "list", url: finalUrl, vendor: here?.kind === "list" ? here.vendor : null }, trail };
    }
    if (depth >= maxDepth) continue;

    const next = candidates(out.html, finalUrl, sites);
    // A link to an ATS ends the search: a reader first, then one without.
    const matched = next.flatMap((c) => (seen.has(c.url) ? [] : [{ c, m: matchUrl(c.url) }]))
      .filter((x): x is { c: Candidate; m: SourceMethod } => x.m !== null)
      .sort((a, b) => Number(b.m.kind === "reader") - Number(a.m.kind === "reader"));
    for (const { c, m } of matched) {
      seen.add(c.url);
      if (emptyReader && sameMethod(m, emptyReader)) continue;
      const linkStep: TrailStep = { url: c.url, depth: depth + 1, result: "matched", note: m.vendor ?? undefined };
      trail.push(linkStep);
      if (await settle(m, linkStep)) return { method: m, trail };
    }
    for (const c of next) enqueue({ url: c.url, depth: depth + 1, score: c.score });
  }
  return { method: emptyReader ?? { kind: "none" }, trail };
}

function note(out: Exclude<Outcome, { kind: "ok" }>): string {
  switch (out.kind) {
    case "captcha":
      return `captcha at ${out.url}; open it and solve it yourself`;
    case "robots_disallowed":
      return out.reason;
    case "blocked":
      return out.status ? `${out.reason} ${out.status}` : out.reason;
    case "error":
      return out.message;
  }
}

export function sameMethod(a: Method, b: Method): boolean {
  if (a.kind === "reader" && b.kind === "reader") return a.vendor === b.vendor && a.board.toLowerCase() === b.board.toLowerCase();
  if (a.kind === "list" && b.kind === "list") return a.url === b.url;
  return a.kind === b.kind;
}

// The next step for a company discovery could not place.
export function nextStep(company: string, d: Discovery): string {
  const last = d.trail.at(-1);
  if (last?.result === "captcha") return last.note ?? `solve the captcha at ${last.url}`;
  const tried = d.trail.filter((s) => s.result !== "search").length;
  return `no job list found for ${company} after ${tried} page${tried === 1 ? "" : "s"}; run /add-ats for ${company}`;
}

const SEARCH_URL = "https://html.duckduckgo.com/html/?q=";
const NOT_EMPLOYERS = /(?:^|\.)(?:linkedin|indeed|glassdoor|bayt|naukrigulf|gulftalent|wikipedia|facebook|x|twitter|instagram|youtube)\.com$/;

// DuckDuckGo's HTML results, which its robots.txt allows. Result links wrap
// the target in `uddg=`.
export async function webSearch(query: string, runner: Runner): Promise<string[]> {
  const url = SEARCH_URL + encodeURIComponent(query);
  if ((await checkRobots(url, runner)).kind !== "allowed") return [];
  let html: string;
  try {
    html = (await runner.http(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, timeoutMs: 20_000 })).html;
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const [, href] of html.matchAll(/class="result__a"[^>]*href="([^"]+)"/g)) {
    const target = absolute(href!, "https://duckduckgo.com/");
    const real = target?.searchParams.get("uddg") ?? target?.href;
    if (real && URL.canParse(real) && !NOT_EMPLOYERS.test(new URL(real).hostname) && !out.includes(real)) out.push(real);
  }
  return out;
}
