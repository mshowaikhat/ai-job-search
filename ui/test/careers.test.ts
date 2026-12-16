// The careers finder (server/discover/careers*.ts), one test per rule, on invented companies and pages: which page is a
// company's job list, and when the script's check alone may call it sure.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  confirmCareersPage, getCareersPage, heldJobs, inboxJobs, open, scoreRuns, setCareersPage, startScoreRun, upsertJob, type CareersPage, type Store,
} from "../server/db/index.ts";
import { aiLoop, findCareersPage, judgePage, readStep, session, stateOf, STEPS, type Ask, type Found } from "../server/discover/careers.ts";
import { check, PER_HOST, PROGRAMME, type Hub, type SearchOut, type Web } from "../server/discover/careers_check.ts";
import { digestHtml, type ReaderAnswer } from "../server/discover/careers_digest.ts";
import { judgeStoredPages, pageOf, pickPage, type CareersDeps } from "../server/discover/careers_follow.ts";
import { parseSearch } from "../server/discover/careers_web.ts";

const COUNTRY = "Saudi Arabia";
const NAME = "Falcon Ledger";
const HOME = "https://www.falconledger.sa/";
const CAREERS = "https://www.falconledger.sa/careers";
const BOARD = "https://job-boards.greenhouse.io/falconledger";

type Page = { html: string; reader?: ReaderAnswer; status?: string; rendered?: string; final?: string };
const page = (title: string, body = "") => `<html><head><title>${title}</title></head><body>${body}</body></html>`;

// A web of invented pages: what the search answers for each query, each page's HTML (and what a browser render shows),
// and a job-system total for some addresses. It counts what was opened and searched.
function fakeWeb(pages: Record<string, Page>, results: Record<string, SearchOut> = {}, totals: Record<string, number> = {}) {
  const opened: string[] = [];
  const searched: string[] = [];
  const web: Web = {
    search: async (q) => (searched.push(q), results[q] ?? { kind: "none" }),
    async page(url, browser) {
      opened.push(url);
      const p = pages[url];
      const host = new URL(url).host;
      if (!p) return { url, final: url, host, status: "http 404" };
      const html = browser && p.rendered !== undefined ? p.rendered : p.html;
      return { url, status: p.status ?? "200", rung: browser ? "headless" : "plain", reader: p.reader ?? null, ...digestHtml(html, p.final ?? url) };
    },
    reader: async () => null,
    vendorTotal: async (url) => (totals[url] === undefined ? null : { vendor: "workday", total: totals[url]! }),
    render: async (url): Promise<Hub> => ({ url, final: url, status: "200", links: [], buttons: [], network: [] }),
    json: async () => null,
  };
  return { web, opened, searched };
}

// The company's own site, found by its bare name, linking its careers page, which links its board.
const SITE: Record<string, Page> = {
  [HOME]: { html: page("Falcon Ledger | Payments for Saudi merchants", `<h1>Falcon Ledger</h1><a href="/careers">Careers</a>`) },
  [CAREERS]: { html: page("Careers at Falcon Ledger", `<h1>Join us</h1><a href="${BOARD}">See open roles</a>`) },
};
const FOUND: Record<string, SearchOut> = { [NAME]: { kind: "results", urls: [{ url: HOME, title: "Falcon Ledger" }] } };
const withBoard = (reader: Partial<ReaderAnswer>, extra: Record<string, Page> = {}) => ({
  ...SITE, [BOARD]: { html: page("Jobs at Falcon Ledger"), reader: { vendor: "greenhouse", board: "falconledger", ...reader } }, ...extra,
});

const answers = (...steps: unknown[]): Ask & { calls: number } => {
  const ask = (async () => {
    ask.calls++;
    const answer = steps.shift();
    if (answer === undefined) throw new Error("the fake AI ran out of answers");
    return { answer, usage: { tokensIn: 1000, tokensOut: 50, costUsd: 0.004, model: "fake" } };
  }) as unknown as Ask & { calls: number };
  ask.calls = 0;
  return ask;
};
const look = (search: string[], open: string[] = []) => ({ action: "look", search, open, url: null, sure: false, reason: "" });
const answer = (url: string | null, sure = true) => ({ action: "answer", search: [], open: [], url, sure, reason: "" });

describe("the script first (rule 8)", () => {
  test("the bare name's top site, its careers link and a board a reader lists postings on is sure with no AI", async () => {
    const { web } = fakeWeb(withBoard({ count: 4 }), FOUND);
    const f = await findCareersPage(NAME, { web, country: COUNTRY, ask: null });
    expect(f.kind).toBe("found");
    if (f.kind !== "found") return;
    expect(f.found).toMatchObject({ outcome: "confirmed", url: BOARD, by: "script", calls: 0, tie: "company site links to it", confirm: "reader greenhouse lists 4" });
  });

  test("with no AI and no sure board, the caller's own discovery runs: the finder hands back its session", async () => {
    const { web } = fakeWeb(SITE, FOUND);
    expect((await findCareersPage(NAME, { web, country: COUNTRY, ask: null })).kind).toBe("fallback");
  });
});

describe("the check (rules 1 to 6)", () => {
  test("an answer the evidence never showed is dropped, whatever the AI said of it (rule 1)", async () => {
    const { web } = fakeWeb(withBoard({ count: 4 }), FOUND);
    const ask = answers(answer("https://careers.made-up.example/jobs"));
    const f = await findCareersPage("Other Name Co", { web, country: COUNTRY, ask });
    if (f.kind !== "found") throw new Error("expected an answer");
    expect(f.found).toMatchObject({ outcome: "none", url: null, by: "ai" });
    expect(f.found.why).toContain("answer not in evidence: dropped");
  });

  test("the AI's own word never makes a page sure: an untied page with postings is held (rules 2 and 4)", async () => {
    const stray = "https://www.hiringhub-sample.com/falcon/openings";
    const pages = { [stray]: { html: page("Openings", `<a href="/job/1001-analyst">Analyst</a><a href="/job/1002-engineer">Engineer</a>`) } };
    const { web } = fakeWeb(pages, { [NAME]: { kind: "results", urls: [{ url: stray, title: "Openings" }] } });
    const s = session(NAME, COUNTRY, web);
    const f = await judgePage(s, stray, { cap: false, from: "test" });
    expect(f.outcome).toBe("held");
    expect(f.tie).toBeNull();
  });

  test("of two sites that both name the company and do not link each other, only the one in the user's country ties (rule 3)", async () => {
    const abroad = "https://www.falconledger.com/";
    const abroadBoard = "https://job-boards.greenhouse.io/falconledgerus";
    const pages: Record<string, Page> = {
      ...withBoard({ count: 3 }),
      [abroad]: { html: page("Falcon Ledger Bank of Ohio", `<h1>Falcon Ledger</h1><a href="${abroadBoard}">Careers</a>`) },
      [abroadBoard]: { html: page("Jobs"), reader: { vendor: "greenhouse", board: "falconledgerus", count: 9 } },
    };
    const { web } = fakeWeb(pages, FOUND);
    const s = session(NAME, COUNTRY, web);
    await findCareersPage(NAME, { web, country: COUNTRY, ask: null }, s);
    s.ctx.ev.digests.push({ ...(await web.page(abroad, false)), linkedFrom: "search" });
    const v = await check(s.ctx, abroadBoard, s.budget);
    expect(v.sure).toBe(false);
    expect(s.ctx.ev.homes.map((h) => h.host)).toEqual(["www.falconledger.sa"]);
  });

  test("a site that refuses tools ties by its initials in the user's country domain; a board's scheme-less link back to it ties the board (rules 2 and 4)", async () => {
    const name = "Falcon Ledger Bank";
    const board = "https://job-boards.greenhouse.io/flbcareers";
    const pages = (home: string): Record<string, Page> => ({
      [home]: { html: "", status: "robots disallowed" },
      [board]: { html: page("Careers", `<a href="//${new URL(home).host}/en/">Home</a>`), reader: { vendor: "greenhouse", board: "flbcareers", count: 6 } },
    });
    const found = (home: string): Record<string, SearchOut> => ({ [name]: { kind: "results", urls: [{ url: home, title: "FLB | Personal and business banking" }] } });
    const local = fakeWeb(pages("https://flb.sa/"), found("https://flb.sa/"));
    expect(await judgePage(session(name, COUNTRY, local.web), board, { cap: false, from: "test" })).toMatchObject({ outcome: "confirmed", tie: "board links back to the company site" });
    // The same initials on a domain outside the user's country are not the company's site: the board stays held.
    const abroad = fakeWeb(pages("https://flb.com/"), found("https://flb.com/"));
    expect(await judgePage(session(name, COUNTRY, abroad.web), board, { cap: false, from: "test" })).toMatchObject({ outcome: "held", tie: null });
  });

  test("a domain of the name's first words run together is the company's; a careers page whose contact address is on it ties (rules 2 and 4)", async () => {
    const name = "Falcon Ledger Cooperative Insurance";
    const home = "https://www.falconledger.com/en/home";
    const answer = "https://www.flci.example/en/careers";
    const careers = (contact: string) => ({
      [home]: { html: "", status: "robots disallowed" },
      [answer]: { html: page("Careers", contact), rendered: page("Careers", `<p>There are no open positions at the moment.</p>${contact}`) },
    });
    const found = { [name]: { kind: "results", urls: [{ url: home, title: "Falcon Ledger Cooperative Insurance Company | Home" }] } } as Record<string, SearchOut>;
    const mailed = fakeWeb(careers(`<a href="mailto:hr@falconledger.com">Write to us</a>`), found);
    expect(await judgePage(session(name, COUNTRY, mailed.web), answer, { cap: false, from: "test" })).toMatchObject({ tie: "board links back to the company site" });
    const silent = fakeWeb(careers("<p>Write to us</p>"), found);
    expect(await judgePage(session(name, COUNTRY, silent.web), answer, { cap: false, from: "test" })).toMatchObject({ outcome: "held", tie: null });
  });

  test("a portal whose own home links the company's site ties its list; a page of another board on a job system's host does not (rule 4)", async () => {
    const portal = "https://jobs.flportal.example/";
    const list = "https://jobs.flportal.example/jobs";
    const blocked = { [HOME]: { html: "", status: "robots disallowed" } };
    const found = { [NAME]: { kind: "results", urls: [{ url: HOME, title: "Falcon Ledger" }] } } as Record<string, SearchOut>;
    const pages: Record<string, Page> = {
      ...blocked,
      [portal]: { html: page("Career portal", `<a href="https://www.falconledger.sa/">Falcon Ledger</a>`) },
      [list]: { html: page("Career portal"), rendered: page("Career portal", "<p>There are no open positions at the moment.</p>") },
    };
    const own = fakeWeb(pages, found);
    const s = session(NAME, COUNTRY, own.web);
    s.ctx.ev.digests.push({ ...(await own.web.page(portal, false)), linkedFrom: "name guess" });
    expect(await judgePage(s, list, { cap: false, from: "test" })).toMatchObject({ outcome: "confirmed", tie: "board links back to the company site" });

    const other = "https://job-boards.greenhouse.io/falconledgerksa";
    const shared: Record<string, Page> = {
      ...blocked,
      [other]: { html: page("Jobs", `<a href="https://www.falconledger.sa/">Home</a>`), reader: { vendor: "greenhouse", board: "falconledgerksa", count: 2 } },
      [BOARD]: { html: page("Jobs"), reader: { vendor: "greenhouse", board: "falconledger", count: 4 } },
    };
    const ats = fakeWeb(shared, found);
    const t = session(NAME, COUNTRY, ats.web);
    t.ctx.ev.digests.push({ ...(await ats.web.page(other, false)), linkedFrom: "name guess" });
    expect(await judgePage(t, BOARD, { cap: false, from: "test" })).toMatchObject({ outcome: "held", tie: null });
  });

  test("a reader's zero never confirms a list; the job system's own total does (rule 5)", async () => {
    const zero = fakeWeb(withBoard({ count: 0 }), FOUND);
    const s0 = session(NAME, COUNTRY, zero.web);
    expect(await judgePage(s0, BOARD, { cap: false, from: "test" })).toMatchObject({ outcome: "unsure", confirm: null });
    const total = fakeWeb(withBoard({ count: 0 }), FOUND, { [BOARD]: 12 });
    const s1 = session(NAME, COUNTRY, total.web);
    expect(await judgePage(s1, BOARD, { cap: false, from: "test" })).toMatchObject({ outcome: "confirmed", confirm: "workday states 12" });
  });

  test("a list on the company's own site is confirmed when two of its postings open as postings (rule 5)", async () => {
    const list = "https://www.falconledger.sa/careers/openings";
    const posting = (n: number) => `https://www.falconledger.sa/careers/job/${n}-analyst`;
    const pages: Record<string, Page> = {
      ...SITE,
      [CAREERS]: { html: page("Careers at Falcon Ledger", `<a href="${list}">Open positions</a>`) },
      [list]: { html: page("Open positions", `<a href="${posting(1001)}">Analyst</a><a href="${posting(1002)}">Analyst II</a>`) },
      [posting(1001)]: { html: page("Analyst", "<h2>Requirements</h2><p>Apply now</p>") },
      [posting(1002)]: { html: page("Analyst II", "<h2>Responsibilities</h2><p>Apply now</p>") },
    };
    const { web } = fakeWeb(pages, FOUND);
    const f = await judgePage(session(NAME, COUNTRY, web), list, { cap: false, from: "test" });
    expect(f).toMatchObject({ outcome: "confirmed", tie: "same site", confirm: "two samples open as postings" });
  });

  test("a rendered page that says it has no openings confirms an empty list; a conditional sentence does not (rule 5)", async () => {
    const empty = "https://www.falconledger.sa/careers/vacancies";
    const say = (line: string) => ({ html: page("Vacancies"), rendered: page("Vacancies", `<p>${line}</p>`) });
    const sure = fakeWeb({ ...SITE, [empty]: say("There are no open positions at the moment.") }, FOUND);
    expect(await judgePage(session(NAME, COUNTRY, sure.web), empty, { cap: false, from: "test" })).toMatchObject({ outcome: "confirmed" });
    const maybe = fakeWeb({ ...SITE, [empty]: say("If there are no open positions that suit you, join our talent community.") }, FOUND);
    expect(await judgePage(session(NAME, COUNTRY, maybe.web), empty, { cap: false, from: "test" })).toMatchObject({ outcome: "unsure" });
  });

  test("a board titled as one programme is never sure; a later heading about one does not count (rule 6)", async () => {
    const titled = fakeWeb(withBoard({ count: 5 }, { [BOARD]: { html: page("Graduate Programme 2027"), reader: { vendor: "greenhouse", board: "falconledger", count: 5 } } }), FOUND);
    expect((await judgePage(session(NAME, COUNTRY, titled.web), BOARD, { cap: false, from: "test" })).outcome).toBe("unsure");
    const later = page("Jobs at Falcon Ledger", "<h1>Open roles</h1><h2>Are you looking for an internship?</h2>");
    const mentions = fakeWeb(withBoard({ count: 5 }, { [BOARD]: { html: later, reader: { vendor: "greenhouse", board: "falconledger", count: 5 } } }), FOUND);
    expect((await judgePage(session(NAME, COUNTRY, mentions.web), BOARD, { cap: false, from: "test" })).outcome).toBe("confirmed");
    expect(PROGRAMME.test("Professionals, Apprenticeships & Graduates")).toBe(false);
  });

  test("one posting or a sign-in page is never the list (rule 6)", async () => {
    const one = "https://www.falconledger.sa/careers/job/1001-analyst";
    const signin = "https://www.falconledger.sa/careers/login";
    const pages = { ...SITE, [one]: { html: page("Analyst", "<p>Apply now</p>") }, [signin]: { html: page("Sign in") } };
    const { web } = fakeWeb(pages, FOUND, { [one]: 4, [signin]: 4 });
    expect((await judgePage(session(NAME, COUNTRY, web), one, { cap: false, from: "test" })).why).toContain("answer is one posting, not the list");
    const f = await judgePage(session(NAME, COUNTRY, web), signin, { cap: false, from: "test" });
    expect(f.outcome).not.toBe("confirmed");
    expect(f.why).toContain("answer is a sign-in or apply page, not the list");
  });

  test("a page found by today's discovery with no AI is unsure at best (the no-AI cap)", async () => {
    const { web } = fakeWeb(withBoard({ count: 4 }), FOUND);
    const f = await judgePage(session(NAME, COUNTRY, web), BOARD, { cap: true, from: "discovery" });
    expect(f).toMatchObject({ outcome: "unsure", by: "no_ai" });
    expect(f.why.at(-1)).toBe("checked without the AI: unsure at best");
  });
});

describe("what the check doubts of a page, said on the row (items 2, 5 and 6)", () => {
  const judge = async (pages: Record<string, Page>, url: string, results = FOUND, totals: Record<string, number> = {}) =>
    judgePage(session(NAME, COUNTRY, fakeWeb(pages, results, totals).web), url, { cap: false, from: "the company's link" });
  const OTHER = "https://jobs.anatolia-ledger.com/";
  const other = { [OTHER]: { html: page("Jobs at Anatolia Ledger"), reader: { vendor: "greenhouse", board: "anatolia", count: 3 } } };

  test("a page nothing ties to the company names the company's own site it is not linked from, or that none was found", async () => {
    expect(await judge({ ...SITE, ...other }, OTHER)).toMatchObject({ outcome: "held", doubt: { kind: "untied", site: "falconledger.sa" } });
    expect(await judge(other, OTHER, {})).toMatchObject({ outcome: "held", doubt: { kind: "untied", site: null } });
  });

  test("an untied page of a company whose own site sends job seekers to LinkedIn says so", async () => {
    const home = page("Falcon Ledger | Payments", `<h1>Falcon Ledger</h1><a href="https://www.linkedin.com/company/falconledger/jobs/">Careers</a>`);
    expect(await judge({ [HOME]: { html: home }, ...other }, OTHER)).toMatchObject({ outcome: "held", doubt: { kind: "linkedin", site: "falconledger.sa" } });
  });

  test("a sign-in page, a general job board and one programme's site are the wrong page of the right company", async () => {
    const login = "https://www.falconledger.sa/candidate";
    const grads = "https://www.falconledger.sa/careers/graduates";
    const bayt = "https://www.bayt.com/en/company/falcon-ledger-1234/jobs/";
    const linked = {
      ...SITE,
      [CAREERS]: { html: page("Careers at Falcon Ledger", `<a href="${login}">Apply</a><a href="${grads}">Graduate programme</a><a href="${bayt}">Our jobs</a>`) },
      [login]: { html: page("Candidate Login | Falcon Ledger") },
      [grads]: { html: page("Graduate Programme | Falcon Ledger") },
      [bayt]: { html: page("Falcon Ledger jobs | Bayt") },
    };
    expect((await judge(linked, login)).doubt).toEqual({ kind: "signin" });
    expect((await judge(linked, bayt)).doubt).toEqual({ kind: "board" });
    expect((await judge(linked, grads)).doubt).toEqual({ kind: "programme" });
    expect((await judge({ ...withBoard({ count: 4 }) }, BOARD)).doubt).toBeNull();
  });

  test("an Oracle job site's own title names its owner, compared with the company when its site does not link it", async () => {
    const oracle = (lang: string, site = "CX_2001") => `https://ekzy.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/${lang}/sites/${site}`;
    const at = (title: string, lang = "en") => ({ [oracle(lang)]: { html: page(title) } });
    expect((await judge({ ...SITE, ...at("Anatolia Sigorta Kariyer") }, oracle("en"))).doubt).toEqual({ kind: "owner", owner: "Anatolia Sigorta", lang: "en" });
    expect((await judge({ ...SITE, ...at("Careers", "tr") }, oracle("tr"))).doubt).toEqual({ kind: "owner", owner: null, lang: "tr" });
    expect((await judge({ ...SITE, ...at("Falcon Ledger Careers") }, oracle("en"))).doubt).toEqual({ kind: "untied", site: "falconledger.sa" });
    const linked = { ...SITE, [CAREERS]: { html: page("Careers at Falcon Ledger", `<a href="${oracle("en")}">Open roles</a>`) }, ...at("Falcon Group Careers") };
    expect((await judge(linked, oracle("en"))).doubt).toBeNull();
  });

  test("a page the app picked is held for any doubt; the person's own link never is", () => {
    const f = (outcome: Found["outcome"], doubt: Found["doubt"]): Found => ({ outcome, url: BOARD, tie: "same site", confirm: null, why: [], doubt, by: "no_ai", calls: 0, costUsd: null, fetches: 1, searches: 1, ms: 1 });
    expect(pageOf(BOARD, f("unsure", { kind: "programme" }), "ai")).toMatchObject({ state: "held", doubt: { kind: "programme" } });
    expect(pageOf(BOARD, f("unsure", { kind: "signin" }), "owner")).toMatchObject({ state: "unsure", origin: "owner" });
    expect(pageOf(BOARD, f("unsure", null), "ai")).toMatchObject({ state: "unsure", doubt: null });
  });
});

describe("the AI's loop", () => {
  test("each turn is one step the script performs, and the AI's answer is checked by the script", async () => {
    const { web, searched, opened } = fakeWeb(withBoard({ count: 4 }), { ...FOUND, "Falcon Ledger careers": { kind: "results", urls: [{ url: CAREERS, title: "Careers" }] } });
    const ask = answers(look(["Falcon Ledger careers"], ["https://www.linkedin.com/company/falcon-ledger"]), look([], [CAREERS]), answer(BOARD, false));
    const s = session(NAME, COUNTRY, web);
    expect(await aiLoop(s, ask)).toBe(BOARD);
    expect(ask.calls).toBe(3);
    expect(searched).toEqual(["Falcon Ledger careers"]);
    expect(opened.some((u) => u.includes("linkedin"))).toBe(false);
    expect(s.costUsd).toBeCloseTo(0.012);
  });

  test("steps past the limit are not taken, and the AI is told to answer", async () => {
    const { web, opened } = fakeWeb(SITE);
    const turn = (t: number) => look([], Array.from({ length: 3 }, (_, i) => `https://p${t}${i}.example.org/`));
    const ask = answers(turn(0), turn(1), turn(2), turn(3), answer(null));
    await aiLoop(session(NAME, COUNTRY, web), ask);
    expect(opened.length).toBe(STEPS);
  });

  test("an answer that is no step ends the loop: the caller's discovery runs and judges its page", async () => {
    const { web } = fakeWeb(SITE, FOUND);
    const f = await findCareersPage(NAME, { web, country: COUNTRY, ask: answers({ action: "guess" }) });
    expect(f).toMatchObject({ kind: "fallback", problem: "parse" });
    expect(() => readStep({ action: "look", search: [], open: [] })).toThrow();
    expect(() => readStep({ action: "answer", url: 7 })).toThrow();
    expect(readStep({ action: "look", search: ["a", "b", "c"], open: ["x"] })).toEqual({ kind: "look", search: ["a", "b"], open: ["x"] });
  });

  test("a web search turned away is its own outcome, never \"nothing found\"", async () => {
    const { web } = fakeWeb({}, { [NAME]: { kind: "refused", why: "http 403" } });
    const f = await findCareersPage(NAME, { web, country: COUNTRY, ask: answers(answer(null)) });
    expect(f.kind === "found" && f.found.outcome).toBe("search_refused");
    expect(parseSearch(403, "")).toMatchObject({ kind: "refused" });
    expect(parseSearch(200, "<html><body>No results.</body></html>").kind).toBe("none");
  });
});

describe("a follow by name (careers_follow.ts)", () => {
  const deps = (web: Web): CareersDeps => ({ web: () => web, runner: () => async () => { throw new Error("no model in tests"); }, installed: () => true });

  test("no page from the finder means no page: today's discovery does not overrule it", async () => {
    const { web } = fakeWeb(SITE, FOUND);
    let discovered = 0;
    const picked = await pickPage(NAME, { careers: deps(web), ask: answers(answer(null)), discover: async () => (discovered++, { method: { kind: "none" }, trail: [] }) });
    expect(picked).toMatchObject({ kind: "none", refused: false });
    expect(discovered).toBe(0);
  });

  test("a company whose own site sends job seekers to LinkedIn, or has no careers link, ends LinkedIn only with that page (item 3)", async () => {
    const OTHER = "https://jobs.anatolia-ledger.com/";
    const other = { [OTHER]: { html: page("Jobs at Anatolia Ledger"), reader: { vendor: "greenhouse", board: "anatolia", count: 3 } } };
    const results = { ...FOUND, "Falcon Ledger jobs": { kind: "results" as const, urls: [{ url: OTHER, title: "Falcon Ledger jobs" }] } };
    const pick = (home: string, ...steps: unknown[]) =>
      pickPage(NAME, { careers: deps(fakeWeb({ [HOME]: { html: home }, ...other }, results).web), ask: answers(...steps), discover: async () => ({ method: { kind: "none" }, trail: [] }) });
    const toLinkedIn = page("Falcon Ledger", `<h1>Falcon Ledger</h1><a href="/about">About</a><a href="https://www.linkedin.com/company/falcon-ledger/jobs/">Careers</a>`);
    expect(await pick(toLinkedIn, look(["Falcon Ledger jobs"]), answer(OTHER))).toMatchObject({ kind: "none", discovery: { linkedin: "https://www.linkedin.com/company/falcon-ledger" } });
    const noCareers = page("Falcon Ledger", `<h1>Falcon Ledger</h1><a href="/about">About</a><a href="https://sa.linkedin.com/company/falconledger">Follow us</a>`);
    expect(await pick(noCareers, answer(null))).toMatchObject({ kind: "none", discovery: { linkedin: "https://www.linkedin.com/company/falconledger" } });
    // A site with a careers link of its own keeps the finder's verdict: the page elsewhere is held for the person.
    const ownCareers = page("Falcon Ledger", `<h1>Falcon Ledger</h1><a href="/careers">Careers</a><a href="https://www.linkedin.com/company/falconledger">LinkedIn</a>`);
    expect(await pick(ownCareers, look(["Falcon Ledger jobs"]), answer(OTHER))).toMatchObject({ kind: "page", url: OTHER, found: { outcome: "held" } });
  });

  test("the user's own link is never held, and the finder's verdict never overwrites it", () => {
    const held: Found = { outcome: "held", url: BOARD, tie: null, confirm: null, why: [], doubt: { kind: "untied", site: null }, by: "ai", calls: 1, costUsd: 0, fetches: 1, searches: 1, ms: 1 };
    expect(pageOf(BOARD, held, "owner")).toMatchObject({ state: "unsure", origin: "owner", by: "owner" });
    expect(pageOf(BOARD, held, "ai")).toMatchObject({ state: "held", origin: "ai", by: "ai" });
    expect(stateOf({ url: BOARD, sure: false, tie: "same site" }, { refused: false })).toBe("unsure");
  });
});

describe("a held page in the store", () => {
  const store = (): Store => open(":memory:");
  const job = (s: Store, n: number) => upsertJob(s, { source: `company:${NAME}`, url: `${BOARD}/jobs/${n}`, title: `Analyst ${n}`, company: NAME });
  const held: Omit<CareersPage, "judgedAt"> = { url: BOARD, state: "held", origin: "ai", by: "ai", tie: null, confirm: null, why: [], doubt: { kind: "untied", site: "falconledger.sa" } };

  test("its jobs wait out of the Inbox, counted, until the user confirms the page", () => {
    const s = store();
    job(s, 1);
    job(s, 2);
    setCareersPage(s, NAME, held);
    expect(inboxJobs(s)).toEqual([]);
    expect(heldJobs(s, NAME)).toBe(2);
    expect(getCareersPage(s, NAME)?.doubt).toEqual({ kind: "untied", site: "falconledger.sa" });
    expect(confirmCareersPage(s, NAME, BOARD)).toBe(true);
    expect(getCareersPage(s, NAME)).toMatchObject({ state: "unsure", origin: "owner" });
    expect(inboxJobs(s).length).toBe(2);
  });

  test("the user's word for a page wins over a later verdict of the finder on it", () => {
    const s = store();
    setCareersPage(s, NAME, { ...held, state: "unsure", origin: "owner", by: "owner" });
    setCareersPage(s, NAME, held);
    expect(getCareersPage(s, NAME)).toMatchObject({ origin: "owner", state: "unsure" });
    setCareersPage(s, NAME, { ...held, url: CAREERS, state: "confirmed" });
    expect(getCareersPage(s, NAME)).toMatchObject({ origin: "ai", url: CAREERS });
  });

  test("a store from before the finder takes its runs", () => {
    const dir = mkdtempSync(join(tmpdir(), "ksa-careers-"));
    try {
      const path = join(dir, "jobs.db");
      const old = new Database(path, { create: true });
      old.exec(`CREATE TABLE score_runs (
        id INTEGER PRIMARY KEY, runtime TEXT NOT NULL, model TEXT NOT NULL, effort TEXT, lang TEXT NOT NULL, jobs INTEGER NOT NULL,
        started_at TEXT NOT NULL, finished_at TEXT, outcome TEXT CHECK (outcome IN ('ok', 'error')), error TEXT, scored INTEGER,
        duration_ms INTEGER, cost_usd REAL, tokens_in INTEGER, tokens_out INTEGER,
        purpose TEXT NOT NULL DEFAULT 'score' CHECK (purpose IN ('score', 'translate', 'propose', 'titles')))`);
      old.exec("INSERT INTO score_runs (runtime, model, lang, jobs, started_at) VALUES ('claude', 'sonnet', 'en', 3, '2026-12-01T00:00:00Z')");
      old.close();
      const s = open(path);
      startScoreRun(s, { purpose: "careers", runtime: "claude", model: "sonnet", effort: "medium", lang: "en", jobs: 1 });
      expect(scoreRuns(s).map((r) => r.purpose)).toEqual(["score", "careers"]);
      s.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("one pass over stored pages with no verdict (item 1)", () => {
  const OTHER = "https://jobs.anatolia-ledger.com/";
  const pages = { ...withBoard({ count: 4 }), [OTHER]: { html: page("Jobs at Anatolia Ledger"), reader: { vendor: "greenhouse", board: "anatolia", count: 3 } } };
  const company = (name: string, careersUrl: string) => ({ name, aliases: [], careersUrl, robotsOverride: null });
  const deps = (web: Web): CareersDeps => ({ web: () => web, runner: () => async () => { throw new Error("no model in tests"); }, installed: () => true });

  test("a check judges at most its cap, stores each verdict as the app's, and never judges a page twice until its link changes", async () => {
    const s = open(":memory:");
    const { web, searched } = fakeWeb(pages, FOUND);
    const list = [company(NAME, OTHER), company("Falcon Ledger Pay", BOARD), { ...company("On LinkedIn", BOARD), careersUrl: null }];
    setCareersPage(s, "Falcon Ledger Pay", { url: BOARD, state: "confirmed", origin: "ai", by: "script", tie: "same site", confirm: "x", why: [], doubt: null });
    const first = await judgeStoredPages(s, list, deps(web), 1);
    // A page the person already reads is never held by an update: the doubt is kept, and the page stays unsure.
    expect(first.judged).toEqual([{ name: NAME, state: "unsure" }]);
    expect(first.left).toBe(0);
    expect(getCareersPage(s, NAME)).toMatchObject({ url: OTHER, state: "unsure", origin: "ai", by: "no_ai", doubt: { kind: "untied", site: "falconledger.sa" } });
    // The finder's own pick with the same doubt, at follow time, is held.
    expect(pageOf(OTHER, await judgePage(session(NAME, COUNTRY, web), OTHER, { cap: false, from: "the finder" }), "ai").state).toBe("held");
    const before = searched.length;
    expect((await judgeStoredPages(s, list, deps(web), 1)).judged).toEqual([]);
    expect(searched.length).toBe(before);
    const relinked = [company(NAME, BOARD)];
    expect((await judgeStoredPages(s, relinked, deps(web), 1)).judged).toEqual([{ name: NAME, state: "confirmed" }]);
  });

  test("a page whose web search was turned away keeps no verdict, and is judged at a later check", async () => {
    const s = open(":memory:");
    const { web } = fakeWeb(pages, { [NAME]: { kind: "refused", why: "captcha" } });
    const pass = await judgeStoredPages(s, [company(NAME, OTHER)], deps(web));
    expect(pass).toMatchObject({ judged: [], left: 1 });
    expect(getCareersPage(s, NAME)).toBeNull();
  });
});

test("one part of a follow takes at most PER_HOST pages from one host", async () => {
  const { web, opened } = fakeWeb(SITE);
  const s = session(NAME, COUNTRY, web);
  const ask = answers(look([], Array.from({ length: 3 }, (_, i) => `${HOME}a${i}`)), look([], Array.from({ length: 3 }, (_, i) => `${HOME}b${i}`)), look([], [`${HOME}c0`, `${HOME}c1`]), answer(null));
  await aiLoop(s, ask);
  expect(opened.length).toBe(PER_HOST);
});
