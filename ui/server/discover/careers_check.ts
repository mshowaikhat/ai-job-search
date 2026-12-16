// The careers finder's check: whether the page an answer names is this company's job list, decided by the script alone.
// Sure needs both a tie to the company's own site and a list the script confirmed for itself. The AI only proposes an
// address; its own "sure" decides nothing, and page text can never raise an answer to sure. Each rule names the failure
// it prevents, from the 75 companies the finder was measured on.
import { isJobUrl } from "../fetch/detect.ts";
import { linkedinCompanySlug, linkedinPage } from "../companies.ts";
import { aggregatorOf } from "./aggregators.ts";
import { isAtsHost, matchUrl } from "./ats.ts";
import { slugCarriesName } from "./linkedin_page.ts";
import { COUNTRIES, type Digest, hostLabels, hostOf, namesCompany, nameTokens, norm, onePosting, type ReaderAnswer, regDomain } from "./careers_digest.ts";

// ---------- the tools the finder works through ----------

// The search engine's answer. A refusal is its own outcome: it says nothing about whether pages exist.
export type SearchOut = { kind: "results"; urls: { url: string; title: string }[] } | { kind: "none" } | { kind: "refused"; why: string };

// A page rendered in the browser for the hub pass: every anchor (shadow roots included), clickable non-anchors with an
// address in their attributes, the addresses the page loaded, and its HTML.
export type Hub = {
  url: string;
  final: string;
  status: string;
  title?: string;
  text?: string;
  links: [string, string][];
  buttons: [string, string][];
  network: string[];
  html?: string;
};

// The web as the finder sees it: the app's own search and fetching (careers_web.ts), or a recorded copy for replays.
// Every method honours robots, takes one request at a time per host and never signs in or submits a form.
export interface Web {
  search(query: string): Promise<SearchOut>;
  // The digest of one page with what a job-system reader answers for it. `browser` renders it first.
  page(url: string, browser: boolean): Promise<Omit<Digest, "linkedFrom">>;
  // What a reader answers for a job system's address (a data address a page loaded).
  reader(url: string): Promise<ReaderAnswer | null>;
  // The job system's own unfiltered count: Workday's total, Oracle's TotalJobsCount for the site number.
  vendorTotal(url: string, oracleSite: string | null): Promise<{ vendor: string; total: number } | null>;
  render(url: string): Promise<Hub>;
  // A GET of the page's own job data as JSON, or null.
  json(url: string): Promise<unknown>;
}

// Requests per host one part of a follow may make: the AI's steps and the script first share one allowance, and the
// check has its own, so a long AI search cannot starve it (iteration 20).
export const PER_HOST = 6;
export type Budget = { hosts: Map<string, number>; fetches: number };
export const newBudget = (): Budget => ({ hosts: new Map(), fetches: 0 });

export type Search = { query: string; urls: { url: string; title: string }[] };
// Everything a follow saw: the searches with results, every page opened, and the company sites the check tied.
export type Evidence = { digests: Digest[]; searches: Search[]; homes: { host: string; how: string }[]; refused: boolean };
export const newEvidence = (): Evidence => ({ digests: [], searches: [], homes: [], refused: false });

export type Ctx = { web: Web; name: string; country: string; ev: Evidence };

const tldsOf = (country: string) => COUNTRIES[country]?.tlds ?? ["com"];

// Opens a page for the evidence, within the budget: one take per page, as the measured runs counted.
export async function open(ctx: Ctx, url: string, from: string | null, budget: Budget, browser = false): Promise<Digest> {
  const host = new URL(url).host;
  const n = budget.hosts.get(host) ?? 0;
  if (n >= PER_HOST) return { url, final: url, host, status: "host limit", linkedFrom: from };
  budget.hosts.set(host, n + 1);
  const d = await ctx.web.page(url, browser);
  budget.fetches += 1 + (!browser && d.rung === "headless" ? 1 : 0) + (d.reader && !d.reader.error ? 1 : 0);
  return { ...d, linkedFrom: from };
}

export async function search(ctx: Ctx, query: string): Promise<SearchOut> {
  const s = await ctx.web.search(query);
  if (s.kind === "results") ctx.ev.searches.push({ query, urls: s.urls });
  if (s.kind === "refused") ctx.ev.refused = true;
  return s;
}

// ---------- the company's own site ----------

// Encyclopedias, news, market data and job aggregators are never a company's site.
const NOT_COMPANY = /wikipedia|crunchbase|bloomberg|reuters|zawya|argaam|tadawul|glassdoor/i;
const NOT_LISTS = /(?:^|\.)(?:indeed|glassdoor|bayt|builtin|akhtaboot|wellfound|levels\.fyi|jobteaser|flexa|ziprecruiter|monster|gulftalent|naukrigulf|tanqeeb|wuzzuf|sabbar|careers-ksa|dailyremote|enhancv|sifted|peerlist|theladders|crunchbase|zoominfo|wikipedia)\./i;
const siteHost = (host: string) => !isAtsHost(host) && !aggregatorOf(`https://${host}/`) && !NOT_LISTS.test("." + host);
export const companySite = (url: string) => siteHost(new URL(url).host.toLowerCase()) && !aggregatorOf(url) && !NOT_COMPANY.test(url);

const LEGALISH = /^(?:the|company|co|inc|ltd|llc|plc|corp|corporation|sa|ag|se|gmbh|and|of|for|al)$/;
const acronym = (name: string) => nameTokens(name).filter((t) => !LEGALISH.test(t)).map((t) => t[0]).join("");
// A domain carries the name when a label is the whole name run together, one word of it, or its first words run
// together ("Falcon Ledger Cooperative Insurance" at falconledger.com).
const carriesName = (host: string, name: string) => {
  const labels = hostLabels(regDomain(host));
  const toks = nameTokens(name);
  const leading = toks.slice(1).map((_, i) => toks.slice(0, i + 2).join(""));
  return labels.includes(toks.join("")) || leading.some((l) => labels.includes(l)) || toks.filter((t) => t.length >= 3).some((t) => labels.includes(t));
};

// The sites the script ties to the company, from the evidence and never from memory (rule 2):
// - a page on a domain carrying a word of the name, that names the company;
// - the top result of the search for the bare name (not "<name> careers", which ranks aggregators first) that is a
//   company site, opened, and naming the company by all its words or its initials (it 4, it 9);
// - when that site refuses tools or times out, the result's own address and title, if the domain carries the name and
//   the title names it (it 26), or the domain is its initials in the user's country domain and the title says them.
export function homesOf(ev: Evidence, name: string, country: string): Evidence["homes"] {
  const out: Evidence["homes"] = [];
  const add = (host: string, how: string) => {
    if (!out.some((h) => regDomain(h.host) === regDomain(host))) out.push({ host, how });
  };
  const tlds = tldsOf(country);
  for (const d of ev.digests) {
    if (!d.title && !d.reader) continue;
    const host = (d.final ? new URL(d.final).host : d.host).toLowerCase();
    if (!siteHost(host) || !carriesName(host, name)) continue;
    if (namesCompany({ ...d, headings: [...(d.headings ?? []), (d.text ?? "").slice(0, 600)] }, name)) add(host, `page ${d.url} names the company`);
    else if (d.linkedFrom === "name guess" && tlds.some((t) => t !== "com" && regDomain(host).endsWith("." + t))) add(host, `name guess in the user's country domain (${regDomain(host)})`);
  }
  const ac = acronym(name);
  const saysInitials = (s: string | undefined) => ac.length >= 3 && new RegExp(`(^|[^a-z0-9])${ac}([^a-z0-9]|$)`).test((s ?? "").toLowerCase());
  for (const s of ev.searches.filter((x) => x.query === name)) {
    const top = s.urls.find((u) => companySite(u.url));
    if (!top) continue;
    const d = ev.digests.find((x) => norm(x.url) === norm(top.url) || norm(x.final) === norm(top.url));
    if (!d || !/^2/.test(d.status)) {
      const th = new URL(top.url).host.toLowerCase();
      if (carriesName(th, name) && namesCompany({ host: th, title: top.title }, name)) add(th, `top search result for "${s.query}" (unopened) is on a domain carrying the name and titled with it`);
      // Initials are short and shared abroad ("Falcon Ledger Bank" at flb.sa), so a domain outside the user's country
      // never counts this way.
      else if (hostLabels(regDomain(th))[0] === ac && tlds.some((t) => t !== "com" && regDomain(th).endsWith("." + t)) && saysInitials(top.title)) add(th, `top search result for "${s.query}" (unopened) is the company's initials in the user's country domain, titled with them`);
      continue;
    }
    const host = new URL(d.final ?? d.url).host.toLowerCase();
    const hay = [d.title, d.siteName, ...(d.headings ?? []).slice(0, 3)].join(" ");
    const byInitials = saysInitials(hay) || (ac.length >= 3 && hostLabels(regDomain(host)).includes(ac));
    if (namesCompany({ ...d, headings: [...(d.headings ?? []), (d.text ?? "").slice(0, 300)] }, name) || byInitials) add(host, `top search result for "${s.query}" names the company`);
  }
  return out;
}

// Namesakes (rule 3, it 23): when two company-site domains both name the company and neither links the other, only those
// in the user's country count: its country domain, or its name or cities on the page. None qualifying is no tie.
// Failure example: a Saudi bank's name found a namesake bank in the United States and its job board, tied by that bank's
// own link.
export function namesakeFilter(homes: Evidence["homes"], ev: Evidence, country: string): Evidence["homes"] {
  const links = (a: string, b: string) => ev.digests.some((x) => regDomain(x.host) === a && (x.outDomains ?? []).includes(b));
  const doms = [...new Set(homes.map((h) => regDomain(h.host)))];
  if (!doms.some((a) => doms.some((b) => a !== b && !links(a, b) && !links(b, a)))) return homes;
  const words = COUNTRIES[country]?.words;
  const local = (dom: string) =>
    tldsOf(country).some((t) => t !== "com" && dom.endsWith("." + t)) ||
    (!!words && ev.digests.some((x) => regDomain(x.host) === dom && words.test([x.title, x.siteName, ...(x.headings ?? []), x.text].join(" "))));
  return homes.filter((h) => local(regDomain(h.host)));
}

// ---------- boards ----------

const sharedAts = (host: string) => isAtsHost(host) && host.split(".").length <= 3 && !/\.(?:fa\.|wd\d+\.)/.test(host);

// Same board: same address, same reader board, or the same tenant path on a shared job-system host (it 5).
export function sameBoard(a: string, b: string): boolean {
  if (norm(a) === norm(b)) return true;
  const ma = matchUrl(a), mb = matchUrl(b);
  if (ma?.kind === "reader" && mb?.kind === "reader" && ma.vendor === mb.vendor && ma.board.toLowerCase() === mb.board.toLowerCase()) return true;
  let ua: URL, ub: URL;
  try {
    ua = new URL(a);
    ub = new URL(b);
  } catch {
    return false;
  }
  if (ua.host.replace(/^www\./, "") !== ub.host.replace(/^www\./, "")) return false;
  const site = (u: URL) => /sites\/([^/]+)/.exec(u.pathname)?.[1]?.toLowerCase();
  if (/oraclecloud/.test(ua.host) || /\/sites\//.test(ua.pathname)) return site(ua) === site(ub);
  if (sharedAts(ua.host)) return ua.pathname.split("/")[1]?.toLowerCase() === ub.pathname.split("/")[1]?.toLowerCase();
  return true;
}

// A board titled or linked as one programme is never the job list (rule 6). It names one programme, not a list that
// also mentions one ("Professionals, Apprenticeships & Graduates", it 11). Only the page's title, its first heading and
// the link to the board are read: a list with a later "Are you looking for an internship?" heading is still the list.
export const PROGRAMME = /tamheer|تمهير|co-?op\b|cooperative training|internships?\b|(?:graduate|trainee|summer|development) (?:program|programme|scheme)/i;

// A job system's sign-in or apply step (rule 6): never the list. A Workday `.../introduceYourself` is stored as the
// board's list address instead (it 15).
export const SIGNIN = /\/(?:introduceYourself|login|signin|sign-in|userHome|apply|register)\/?$/i;

// "If there are no vacancies that suit you, join our talent community" is a conditional, not a statement of none (it 3).
const realEmpty = (line: string | null | undefined) => !!line && !/\b(?:if|in case|when|whenever)\b|إذا|في حال/i.test(line);
const LIST_PATH = /\/(?:jobs|search|job-search|job-search-results|vacancies|positions|openings)\/?$/i;
const NO_RESULTS = /(?:^|[.!\s])no (?:results|jobs|positions|vacancies|openings) (?:were )?found\b|لا توجد نتائج/i;

const POSTING_WORDS = /apply|requirements|qualifications|responsibilit|job (?:id|description)|تقدم|المؤهلات/i;
const looksPosting = (d: Digest) => (d.jsonLdPostings ?? 0) > 0 || POSTING_WORDS.test((d.text ?? "") + (d.headings ?? []).join(" "));

// How many of the first two samples open as postings, in the browser when the plain page is thin.
async function samplesOk(ctx: Ctx, samples: string[], budget: Budget, from: string): Promise<number> {
  let ok = 0;
  for (const s of samples.slice(0, 2)) {
    let d = await open(ctx, s, from, budget);
    if (!looksPosting(d) && d.rung === "plain" && /^2/.test(d.status)) d = await open(ctx, s, from, budget, true);
    if (looksPosting(d)) ok++;
  }
  return ok;
}

// ---------- the check ----------

// Why the app doubts a page, as the Companies row says it to the person. `untied`: nothing ties it to the company's own
// site (`site`, null when none was found), so it may be another organisation's; `linkedin`: the same, and the company's
// own site sends job seekers to LinkedIn. The rest are pages the check can tell are not the company's job list: the job
// site's own title names another owner (`owner`, or null with the site set up in another language, `lang`), a candidate
// sign-in page, a general job board, or one training programme's site. Any doubt holds a page the app picked.
export type Doubt =
  | { kind: "untied"; site: string | null }
  | { kind: "linkedin"; site: string }
  | { kind: "owner"; owner: string | null; lang: string | null }
  | { kind: "signin" }
  | { kind: "board" }
  | { kind: "programme" };

export type Verdict = {
  url: string | null;
  sure: boolean;
  // How the page is tied to the company's site, and how the list was confirmed; null when it is not.
  tie: string | null;
  confirm: string | null;
  why: string[];
  doubt: Doubt | null;
};

// Whether an address is in the evidence: a page opened, a link on one, a search result, or the same reader board under
// another address (rule 1, it 16). An answer the evidence never showed is dropped.
export function inEvidence(url: string, ev: Evidence): boolean {
  const n = norm(url);
  return (
    ev.digests.some((d) => norm(d.url) === n || norm(d.final) === n || (d.links ?? []).some(([, h]) => norm(h) === n)) ||
    ev.searches.some((s) => s.urls.some((u) => norm(u.url) === n)) ||
    ev.digests.some((d) => sameBoard(d.url, url) && matchUrl(url)?.kind === "reader")
  );
}

export async function check(ctx: Ctx, url: string | null, caller: Budget, depth = 0): Promise<Verdict> {
  const { ev, name, country } = ctx;
  const why: string[] = [];
  if (!url) return { url: null, sure: false, tie: null, confirm: null, why: ["none is never sure"], doubt: null };
  if (!URL.canParse(url) || !inEvidence(url, ev)) return { url: null, sure: false, tie: null, confirm: null, why: ["answer not in evidence: dropped"], doubt: null };
  let signin = false;
  if (SIGNIN.test(new URL(url).pathname)) {
    const list = url.replace(SIGNIN, "");
    if (matchUrl(list)?.kind === "reader") {
      why.push(`sign-in step rewritten to the board's list ${list}`);
      url = list;
    } else signin = true;
  }
  const budget = newBudget();
  const answer = url;
  try {
    let d = ev.digests.find((x) => norm(x.url) === norm(answer) || norm(x.final) === norm(answer));
    if (!d) {
      d = await open(ctx, answer, null, budget);
      ev.digests.push(d);
    }
    let sure = true;
    if (signin) {
      sure = false;
      why.push("answer is a sign-in or apply page, not the list");
    }
    if (onePosting(answer)) {
      sure = false;
      why.push("answer is one posting, not the list");
    }

    // ---- tie ----
    if (!ev.searches.some((x) => x.query === name)) await search(ctx, name);
    for (const s of ev.searches.filter((x) => x.query === name)) {
      const top = s.urls.find((u) => companySite(u.url));
      if (top && !ev.digests.some((x) => norm(x.url) === norm(top.url))) ev.digests.push(await open(ctx, top.url, "search", budget));
    }
    // The answer page cannot make its own domain the company's site: only other pages can.
    const others = ev.digests.filter((x) => norm(x.url) !== norm(answer) && norm(x.final) !== norm(answer));
    const homes = namesakeFilter(homesOf({ ...ev, digests: others }, name, country), ev, country);
    // A domain the company's site links whose name equals the site's (example.sa links example.ai) is the company's too.
    for (const h of [...homes]) {
      const label = regDomain(h.host).split(".")[0]!;
      for (const x of ev.digests.filter((y) => regDomain(y.host) === regDomain(h.host)))
        for (const od of x.outDomains ?? [])
          if (od.split(".")[0] === label && !homes.some((k) => regDomain(k.host) === od) && !isAtsHost(od)) homes.push({ host: od, how: `${regDomain(h.host)} links ${od}, same name` });
    }
    ev.homes = homes;
    const homeSet = new Set(homes.map((h) => regDomain(h.host)));
    const onHome = (x: Digest) => homeSet.has(regDomain(x.host)) || homeSet.has(regDomain(new URL(x.final ?? x.url).host));
    const boards = [answer, d.url, d.final].filter(Boolean) as string[];
    const linksBoard = (x: Digest) =>
      (x.links ?? []).some(([, h]) => boards.some((b) => sameBoard(h, b))) ||
      ev.digests.some((y) => y !== x && boards.some((b) => norm(y.final) === norm(b)) && (x.links ?? []).some(([, h]) => norm(h) === norm(y.url)));
    let tie: string | null = null;
    if (onHome(d)) tie = "same site";
    else if (ev.digests.some((x) => onHome(x) && linksBoard(x)) || ev.digests.some((x) => onHome(x) && norm(x.url) === norm(d!.linkedFrom))) tie = "company site links to it";
    else if (d.reader?.company && namesCompany({ host: "", title: d.reader.company }, name)) tie = "reader names the company";
    // Back to the company site, from the board or the home page of the board's own host (a portal whose home links the
    // company's site while its list does not): an address in its raw HTML, or a link written without a scheme
    // ("//site/"). Never a job system's host, whose home other companies' boards share, and never a deeper page, which
    // on a site listing many companies may be another company's.
    else if (
      ev.digests.filter((x) => {
        const u = new URL(x.final ?? x.url);
        return x === d || (/^2/.test(x.status) && u.pathname.replace(/\/+$/, "") === "" && !isAtsHost(u.host) && u.host === hostOf(d!.final ?? d!.url));
      })
        .flatMap((x) => [...(x.outDomains ?? []), ...(x.links ?? []).map(([, h]) => regDomain(new URL(h).host))])
        .some((x) => homeSet.has(x) && !isAtsHost(x))
    ) tie = "board links back to the company site";
    if (!tie && homes.length) {
      // The script opens up to 3 careers pages of the company's site itself and looks for a link or redirect to the
      // board (it 6).
      const seen = new Set(ev.digests.map((x) => norm(x.url)));
      const cands: string[] = [];
      for (const x of ev.digests.filter(onHome))
        for (const [t, h] of x.links ?? []) if (/career|job|join|vacanc|وظ|توظيف/i.test(t + " " + new URL(h).pathname) && !seen.has(norm(h)) && !cands.includes(h)) cands.push(h);
      for (const h0 of homes)
        for (const p of ["/careers", "/en/careers", "/"]) {
          const h = `https://${h0.host}${p}`;
          if (!seen.has(norm(h)) && !cands.includes(h)) cands.push(h);
        }
      for (const c of cands.slice(0, 3)) {
        const x = await open(ctx, c, "crawl", budget);
        ev.digests.push(x);
        seen.add(norm(c));
        const lands = boards.some((b) => sameBoard(x.final ?? x.url, b));
        if (/^2/.test(x.status) && (onHome(x) || lands)) {
          if (lands) {
            tie = "company careers link redirects to it";
            break;
          }
          if (linksBoard(x)) {
            tie = "company site links to it (script crawl)";
            break;
          }
        }
      }
    }
    if (tie) why.push("tie: " + tie);
    else {
      sure = false;
      why.push(homes.length ? "page not tied to the company's site" : "no company site known and no tie");
    }
    const anchorTexts = ev.digests.flatMap((x) => (x.links ?? []).filter(([, h]) => boards.some((b) => norm(h) === norm(b))).map(([t]) => t));
    const programme = PROGRAMME.test([d.title, ...(d.headings ?? []).slice(0, 1)].join(" ")) || anchorTexts.some((t) => PROGRAMME.test(t)) || PROGRAMME.test(answer);
    if (programme) {
      sure = false;
      why.push("titled or linked as a programme, not the job list");
    }
    const doubt = doubtOf({ d, answer, name, tie, homes, ev, signin, programme });
    if (doubt) why.push(`doubt: ${JSON.stringify(doubt)}`);

    // ---- a confirmed list (rule 5) ----
    let confirm: string | null = null;
    // A reader's count of 0 never confirms (it 2: a board the reader filtered to nothing had jobs).
    if (d.reader && !d.reader.error && (d.reader.count ?? 0) >= 1) confirm = `reader ${d.reader.vendor} lists ${d.reader.count}`;
    if (!confirm) {
      const v = await ctx.web.vendorTotal(d.final ?? d.url, d.oracleSite ?? null);
      if (v) {
        budget.fetches++;
        why.push(`${v.vendor} states ${v.total} jobs`);
        if (v.total >= 1) confirm = `${v.vendor} states ${v.total}`;
      }
    }
    if (!confirm && (d.postingLinks ?? 0) >= 2) {
      const ok = await samplesOk(ctx, d.postingSamples ?? [], budget, d.url);
      why.push(`samples ${ok}/2 open as postings`);
      if (ok >= 2) confirm = "two samples open as postings";
    }
    if (!confirm && realEmpty(d.emptyStatement) && d.rung !== "plain") confirm = "states no openings (rendered)";
    if (!confirm && d.rung !== "plain" && LIST_PATH.test(new URL(d.final ?? d.url).pathname) && NO_RESULTS.test(d.text ?? "")) confirm = "a job-list address says no results found (rendered)";
    if (!confirm && d.rung === "plain" && /^2/.test(d.status)) {
      const b = await open(ctx, d.url, d.linkedFrom ?? null, budget, true);
      if ((b.postingLinks ?? 0) >= 2) {
        const ok = await samplesOk(ctx, b.postingSamples ?? [], budget, d.url);
        why.push(`browser render: samples ${ok}/2 open as postings`);
        if (ok >= 2) confirm = "browser render: two samples open as postings";
      } else if (realEmpty(b.emptyStatement)) confirm = "browser render: states no openings";
      else if (LIST_PATH.test(new URL(b.final ?? b.url).pathname) && NO_RESULTS.test(b.text ?? "")) confirm = "browser render: a job-list address says no results found";
      else why.push(`browser render: ${b.status}, ${b.postingLinks ?? 0} posting links`);
    }
    if (!confirm && d.reader?.vendor === "successfactors" && !/\/search\/?$/.test(new URL(d.final ?? d.url).pathname)) {
      // A SuccessFactors site's own search page is the same list; rendered, it shows rows or says it has none (it 12).
      const s = await open(ctx, `${new URL(d.final ?? d.url).origin}/search/?q=&locationsearch=`, d.url, budget, true);
      if ((s.postingLinks ?? 0) >= 2) {
        const ok = await samplesOk(ctx, s.postingSamples ?? [], budget, d.url);
        why.push(`search page render: samples ${ok}/2 open as postings`);
        if (ok >= 2) confirm = "SuccessFactors search page: two samples open as postings";
      } else if (realEmpty(s.emptyStatement)) confirm = "SuccessFactors search page states no openings (rendered)";
      else why.push(`search page render: ${s.status}, ${s.postingLinks ?? 0} posting links`);
    }
    if (!confirm && depth === 0) {
      const p = await hubPass(ctx, d, budget);
      why.push("hub pass: " + p.how);
      if (p.verdict) return { ...p.verdict, why: [...why, ...p.verdict.why] };
      if (p.confirm) confirm = p.confirm;
    }
    if (confirm) why.push("list: " + confirm);
    else {
      sure = false;
      why.push("list not confirmed");
    }
    return { url: answer, sure, tie, confirm, why, doubt };
  } finally {
    caller.fetches += budget.fetches;
  }
}

// ---------- doubts ----------

// A candidate sign-in page by its title or first heading (a job system's own address is SIGNIN).
const SIGNIN_TITLE = /\b(?:sign[ -]?in|log[ -]?in|candidate (?:home|login|portal|profile)|my (?:profile|applications))\b|تسجيل الدخول/i;
// Words a job site's title uses for itself, never its owner's name.
const SITE_WORDS = /\b(?:careers?|jobs?|job search|vacanc(?:y|ies)|openings?|opportunities|join (?:us|our team)|work(?:ing)? (?:with|at) us|candidate experience|recruiting|recruitment|talent|search|home|en|ar|at|with|kariyer|karriere|empleo|emplois?|carri[eè]res?|oracle|hcm|cloud)\b|[|:–—-]/gi;
// An Oracle candidate-experience site: /hcmUI/CandidateExperience/<language>/sites/<site>.
const ORACLE_PATH = /\/CandidateExperience\/([a-z]{2}(?:-[a-z]{2})?)\/sites\//i;

// The company's own site sends job seekers to LinkedIn: a link to its LinkedIn page worded as careers or jobs, or to
// the page's jobs.
const careersToLinkedIn = (d: Digest) => (d.linkedin ?? []).some(([t, h]) => JOBISH.test(t) || /\/company\/[^/]+\/jobs/i.test(h));
const JOBISH = /career|job|join|vacanc|opening|work with us|وظ|توظيف/i;

// What the check doubts of a page, most specific first. An Oracle site's own title is compared with the company only when
// the company's site does not link it: a group's site may carry its companies' lists.
function doubtOf({ d, answer, name, tie, homes, ev, signin, programme }: {
  d: Digest; answer: string; name: string; tie: string | null; homes: Evidence["homes"]; ev: Evidence; signin: boolean; programme: boolean;
}): Doubt | null {
  const head = [d.title, ...(d.headings ?? []).slice(0, 1)].join(" ");
  if (signin || (SIGNIN_TITLE.test(head) && (d.postingLinks ?? 0) < 2)) return { kind: "signin" };
  const host = new URL(d.final ?? answer).host.toLowerCase();
  if (aggregatorOf(answer) || aggregatorOf(d.final ?? answer) || NOT_LISTS.test("." + host)) return { kind: "board" };
  if (programme) return { kind: "programme" };
  const linked = !!tie && /^(?:same site|company )/.test(tie);
  if (!linked && /\.oraclecloud\.com$/.test(host)) {
    const lang = ORACLE_PATH.exec(new URL(d.final ?? answer).pathname)?.[1]?.toLowerCase() ?? null;
    const owner = [d.siteName, d.title].map((t) => (t ?? "").replace(SITE_WORDS, " ").replace(/\s+/g, " ").trim()).find((t) => t.length >= 3) ?? null;
    if (owner && !namesCompany({ host: "", title: owner }, name)) return { kind: "owner", owner, lang };
    if (!owner && lang && !/^(?:en|ar)\b/.test(lang)) return { kind: "owner", owner: null, lang };
  }
  if (tie) return null;
  const site = homes[0]?.host.replace(/^www\./, "") ?? null;
  const onSite = (x: Digest) => homes.some((h) => regDomain(h.host) === regDomain(x.final ? new URL(x.final).host : x.host));
  if (site && ev.digests.some((x) => onSite(x) && careersToLinkedIn(x))) return { kind: "linkedin", site };
  return { kind: "untied", site };
}

// The company's LinkedIn page, when its own site says its jobs are there (the finder then ends with no careers page, and
// the company is offered to follow on LinkedIn): its careers link goes to LinkedIn, or none of its pages the finder
// opened has a careers link and one links a LinkedIn page carrying the company's name. Null otherwise, and when no
// page of the company's own site was read.
export function linkedinOnlyOf(ev: Evidence, name: string, country: string): string | null {
  const homes = namesakeFilter(homesOf(ev, name, country), ev, country);
  const own = ev.digests.filter((d) => /^2/.test(d.status) && homes.some((h) => regDomain(h.host) === regDomain(hostOf(d.final ?? d.url))));
  const page = (url: string) => linkedinPage(linkedinCompanySlug(url)!);
  const careers = own.flatMap((d) => (d.linkedin ?? []).filter(([t, h]) => JOBISH.test(t) || /\/company\/[^/]+\/jobs/i.test(h)));
  if (careers[0]) return page(careers[0][1]);
  const jobLinks = own.some((d) => JOBISH.test(new URL(d.final ?? d.url).pathname) || (d.links ?? []).some(([t, h]) => JOBISH.test(t + " " + new URL(h).pathname)));
  if (!own.length || jobLinks) return null;
  const mine = own.flatMap((d) => d.linkedin ?? []).find(([, h]) => slugCarriesName(linkedinCompanySlug(h) ?? "", name));
  return mine ? page(mine[1]) : null;
}

// ---------- the hub pass (rule 9, it 27) ----------

// A data address: what a page loads to fill itself in (apply.workable.com/api/v1/widget/accounts/<id>,
// boards-api.greenhouse.io/v1/boards/<board>/jobs), never a list a person reads. It can confirm the page that loads it,
// never replace it: one company went sure on Workable's widget address, another on a board that redirects to its
// careers site.
export const isData = (u: string) => {
  const x = new URL(u);
  return /\/(?:api|widgets?|embed|wday\/cxs|hcmRestApi)(?:\/|$)/i.test(x.pathname) || /(?:^|[.-])api(?:[.-]|$)/i.test(x.hostname);
};

// The list address of the board a job-system address belongs to: the first of host plus its first path part, plus its
// first two, the address without its query, the address, the host's root, that a reader detects as the same board and
// that is not one posting. None for a data address.
export function boardList(u: string): string | null {
  const m = matchUrl(u);
  if (m?.kind !== "reader" || isData(u)) return null;
  const x = new URL(u);
  const segs = x.pathname.split("/").filter(Boolean);
  const cands = [segs[0] && `${x.origin}/${segs[0]}`, segs[1] && `${x.origin}/${segs[0]}/${segs[1]}`, x.origin + x.pathname.replace(/\/+$/, ""), u, `${x.origin}/`].filter(Boolean) as string[];
  for (const c of cands) {
    if (isData(c)) continue;
    const k = matchUrl(c);
    if (k?.kind === "reader" && k.vendor === m.vendor && k.board.toLowerCase() === m.board.toLowerCase() && !onePosting(c)) return c;
  }
  return null;
}

// Every address the rendered page shows: its anchors, buttons that carry one, the addresses it loaded, and job-system
// addresses written anywhere in its HTML.
export function hubAddresses(h: Hub): [string, string][] {
  const out: [string, string][] = [...h.links, ...h.buttons.filter(([, u]) => u).map(([t, u]) => [`(button) ${t}`, u] as [string, string]), ...h.network.map((u) => ["(loaded by the page)", u] as [string, string])];
  const html = (h.html ?? "").split("\\/").join("/").replace(/\\u002F/gi, "/");
  for (const m of html.matchAll(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'<>\\)]*/gi)) {
    try {
      if (isAtsHost(new URL(m[0]).host)) out.push(["(in the page's data)", m[0]]);
    } catch {}
  }
  const seen = new Set<string>();
  return out.filter(([, u]) => URL.canParse(u) && /^https?:/.test(u) && !seen.has(u) && !!seen.add(u));
}

// Job data a list page loaded from its own site: an array where every object has a title and an id, number, posting
// date or description. Counts the objects of the largest such array.
export function jobRecords(body: unknown): number {
  let best = 0;
  const isJob = (o: unknown) =>
    !!o && typeof o === "object" && !Array.isArray(o) &&
    Object.entries(o).some(([k, v]) => /^(?:title|jobtitle|job_title|positiontitle|position_title|postingtitle)$/i.test(k) && typeof v === "string" && v.trim() !== "") &&
    Object.keys(o).some((k) => /^(?:reqid|reqno|jobid|job_id|requisitionid|requisition_id|postingid|id|postingdate|posting_date|posteddate|jobdescription|description)$/i.test(k));
  const walk = (v: unknown, depth: number) => {
    if (depth > 4 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      const n = v.filter(isJob).length;
      if (n && n === v.length) best = Math.max(best, n);
      for (const x of v.slice(0, 3)) walk(x, depth + 1);
    } else for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(body, 0);
  return best;
}

// The answer is not a confirmed list, often a careers hub built by script: render it once and find the list it leads
// to. A board it carries replaces the answer only if the whole check passes on it; otherwise the page's own rendered
// posting links, or the job data it loads, confirm the page itself. No AI turn: one was tried and made no row sure.
async function hubPass(ctx: Ctx, d: Digest, budget: Budget): Promise<{ verdict?: Verdict; confirm?: string; how: string }> {
  const h = await ctx.web.render(d.final ?? d.url);
  budget.fetches++;
  if (h.status !== "200") return { how: `render ${h.status}` };
  const addrs = hubAddresses(h);
  const hd: Digest = {
    url: d.url, final: h.final, host: new URL(h.final).host, status: "200", rung: "headless", title: h.title, text: h.text, headings: d.headings,
    links: addrs, linkedFrom: d.linkedFrom, outDomains: [...new Set(addrs.map(([, u]) => regDomain(new URL(u).host)))],
  };
  ctx.ev.digests.push(hd);
  // a. a job-system board in the rendered links, buttons, loaded addresses or page data
  const boards: string[] = [];
  for (const [, u] of addrs) {
    const b = isData(u) ? null : boardList(u);
    if (b && !boards.some((x) => sameBoard(x, b))) boards.push(b);
  }
  // b. a job-system posting link no reader detects (apply.workable.com/j/<id>): where it lands names the board
  if (!boards.length) {
    const p = h.links.find(([, u]) => isAtsHost(new URL(u).host) && !matchUrl(u) && new URL(u).pathname.split("/").filter(Boolean).length >= 2);
    if (p) {
      const pd = await open(ctx, p[1], hd.url, budget);
      ctx.ev.digests.push(pd);
      const b = pd.final && norm(pd.final) !== norm(p[1]) ? boardList(pd.final) : null;
      if (b) {
        hd.links!.push(["(a posting on this page lands on)", pd.final]);
        boards.push(b);
      }
    }
  }
  for (const b of boards.slice(0, 2)) {
    if (!ctx.ev.digests.some((x) => norm(x.url) === norm(b))) ctx.ev.digests.push(await open(ctx, b, hd.url, budget));
    const v = await check(ctx, b, budget, 1);
    if (v.sure) return { verdict: v, how: `the rendered page carries board ${b}` };
  }
  // c. the page's own posting links, rendered: job addresses, or one-step children of its own path (/positions/<slug>)
  const own = new URL(h.final).host, base = new URL(h.final).pathname.replace(/\/+$/, "");
  const samples = [...new Set(h.links.map(([, u]) => u).filter((u) => {
    const x = new URL(u);
    if (x.host !== own || norm(u) === norm(h.final)) return false;
    const p = x.pathname.replace(/\/+$/, "");
    return isJobUrl(u) || (!!base && p.startsWith(base + "/") && p.slice(base.length + 1).split("/").length === 1);
  }))];
  if (samples.length >= 2 && (await samplesOk(ctx, samples, budget, d.url)) >= 2) return { confirm: `hub pass: ${samples.length} rendered posting links, two open as postings`, how: "rendered posting links" };
  // d. job data the page loaded: a job system's data address whose reader lists at least 1, or its own site's JSON
  for (const [, u] of addrs.filter(([t, u]) => t === "(loaded by the page)" && isData(u) && matchUrl(u)?.kind === "reader").slice(0, 2)) {
    const ra = await ctx.web.reader(u);
    budget.fetches++;
    if (ra && !ra.error && (ra.count ?? 0) >= 1) return { confirm: `hub pass: the page loads its jobs from ${ra.vendor} board ${ra.board}, whose reader lists ${ra.count}`, how: `loads board data ${u}` };
  }
  const mine = h.network.filter((u) => regDomain(new URL(u).host) === regDomain(own) && /job|vacanc|position|requisition|opening|career|search/i.test(new URL(u).pathname + new URL(u).search) && !/\.(?:m?js|css)(?:[?#]|$)/i.test(new URL(u).pathname) && norm(u) !== norm(h.final));
  for (const u of mine.slice(0, 2)) {
    const body = await ctx.web.json(u);
    budget.fetches++;
    const n = jobRecords(body);
    if (n >= 1) return { confirm: `hub pass: the page's own job data lists ${n}`, how: `own job data ${u}` };
  }
  return { how: "nothing found by script" };
}
