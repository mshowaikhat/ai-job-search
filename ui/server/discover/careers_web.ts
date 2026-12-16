// The careers finder's web (careers_check.ts Web): the app's own search, fetch ladder and job-system readers, with
// robots.txt honoured on every request, one request at a time per host, no sign-in and no form submitted. Search runs
// one query per 8 s on this machine, and a refusal is said as one.
import { judgePage, visibleText } from "../fetch/detect.ts";
import { attempt, checkRobots, renderAll, robotsOnce, unconfirmedError, USER_AGENT, type RobotsVerdict, type Runner } from "../fetch/ladder.ts";
import { countReader, isVendorMarketing, matchPage, matchUrl, oracleSiteNumber, type SourceMethod } from "./ats.ts";
import { digestHtml, type Digest, type ReaderAnswer } from "./careers_digest.ts";
import type { Hub, SearchOut, Web } from "./careers_check.ts";
import type { Read, SourceWeb } from "./describe.ts";

const SEARCH_URL = "https://html.duckduckgo.com/html/?q=";
// Aggregators are not here: discovery sees them (aggregators.ts) so it can say a company's jobs were seen on one.
const NOT_EMPLOYERS = /(?:^|\.)(?:linkedin|wikipedia|facebook|x|twitter|instagram|youtube)\.com$/;
// DuckDuckGo turned automated queries away when they came seconds apart; one per 8 s met no refusal in 158.
export const SEARCH_GAP_MS = 8_000;
let lastSearch = 0;
let searchTurn: Promise<unknown> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const clean = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

// DuckDuckGo's HTML results, which its robots.txt allows, at most 8 a query. Result links wrap the target in `uddg=`. A
// page with no results that is not DuckDuckGo's own "No results" is a refusal, never "nothing found".
export function parseSearch(status: number, html: string): SearchOut {
  const urls: { url: string; title: string }[] = [];
  for (const m of html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    try {
      const t = new URL(m[1]!.replace(/&amp;/g, "&"), "https://duckduckgo.com/");
      const real = t.searchParams.get("uddg") ?? t.href;
      if (URL.canParse(real) && !isVendorMarketing(real) && !NOT_EMPLOYERS.test(new URL(real).hostname) && !urls.some((x) => x.url === real)) urls.push({ url: real, title: clean(m[2]!) });
    } catch {}
  }
  if (urls.length) return { kind: "results", urls: urls.slice(0, 8) };
  if (status !== 200 || /anomaly|challenge|captcha|unusual traffic|bots use DuckDuckGo/i.test(html)) return { kind: "refused", why: `http ${status}${/anomaly|challenge/i.test(html) ? " bot challenge" : ""}` };
  if (/No results|class="no-results"/i.test(html)) return { kind: "none" };
  return { kind: "refused", why: `http ${status}, a page that is not a result list` };
}

export function searchWeb(query: string, runner: Runner): Promise<SearchOut> {
  const turn = searchTurn.then(async (): Promise<SearchOut> => {
    const wait = lastSearch + SEARCH_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastSearch = Date.now();
    const url = SEARCH_URL + encodeURIComponent(query);
    const robots = await checkRobots(url, runner);
    if (robots.kind !== "allowed") return { kind: "refused", why: robots.kind === "disallowed" ? "robots.txt" : "robots.txt could not be confirmed" };
    try {
      const page = await runner.http(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, timeoutMs: 20_000 });
      return parseSearch(page.status ?? 0, page.html);
    } catch (e) {
      return { kind: "refused", why: e instanceof Error ? e.message.slice(0, 80) : String(e) };
    }
  });
  searchTurn = turn.catch(() => {});
  return turn;
}

// One request at a time per host, 1.5 s apart.
const HOST_GAP_MS = 1_500;

export function liveWeb(runner: Runner, sessionPrefix = "careers"): Web {
  const hosts = new Map<string, { turn: Promise<unknown>; last: number }>();
  const serial = <T>(host: string, work: () => Promise<T>): Promise<T> => {
    const h = hosts.get(host) ?? { turn: Promise.resolve(), last: 0 };
    hosts.set(host, h);
    const run = h.turn.then(async () => {
      const wait = h.last + HOST_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await work();
      } finally {
        h.last = Date.now();
      }
    });
    h.turn = run.catch(() => {});
    return run;
  };
  // One robots.txt read per site for this finder's life, which is one company's look.
  const robots = new Map<string, Promise<RobotsVerdict>>();
  const robotsOf = (url: string) => {
    const origin = new URL(url).origin;
    if (!robots.has(origin)) robots.set(origin, checkRobots(url, runner));
    return robots.get(origin)!;
  };
  const allowed = async (url: string) => (await robotsOf(url)).kind === "allowed";
  const ctx = (url: string) => ({ runner, sessionPrefix, robots: robotsOnce(url, runner) });
  const readers = new Map<string, Promise<ReaderAnswer>>();

  async function readerOf(url: string, html: string | null): Promise<ReaderAnswer | null> {
    let m: SourceMethod | null = matchUrl(url);
    if ((!m || m.kind !== "reader") && html) m = matchPage(html, url);
    if (!m || m.kind !== "reader") return null;
    const method = m;
    const id = `${method.vendor}:${method.board.toLowerCase()}`;
    if (!readers.has(id)) {
      readers.set(id, serial(new URL(method.url).host, () => countReader(method)).then((n) =>
        n.kind === "ok" ? { vendor: method.vendor, board: method.board, count: n.count, company: n.company ?? null } : { vendor: method.vendor, board: method.board, error: n.message.slice(0, 120) },
      ));
    }
    return readers.get(id)!;
  }

  async function headless(url: string): Promise<{ ok: true; html: string; finalUrl: string } | { ok: false; why: string }> {
    const out = await serial(new URL(url).host, () => attempt("headless", url, ctx(url)));
    if (out.kind === "ok") return { ok: true, html: out.html, finalUrl: out.finalUrl || url };
    return { ok: false, why: `headless ${out.kind}${"message" in out ? ": " + out.message.slice(0, 60) : ""}` };
  }

  return {
    search: (query) => searchWeb(query, runner),

    async page(url, browser) {
      const host = new URL(url).host;
      const robotsAnswer = await robotsOf(url);
      if (robotsAnswer.kind !== "allowed") return { url, final: url, host, status: robotsAnswer.kind === "disallowed" ? "robots disallowed" : "robots unconfirmed" };
      if (browser) {
        const h = await headless(url);
        return h.ok ? { url, status: "200", rung: "headless", ...digestHtml(h.html, h.finalUrl) } : { url, final: url, host, status: h.why };
      }
      let got: { status: number; finalUrl: string; html: string };
      try {
        const p = await serial(host, () => runner.http(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" }, timeoutMs: 20_000 }));
        got = { status: p.status ?? 0, finalUrl: p.finalUrl || url, html: p.html.slice(0, 3_000_000) };
      } catch (e) {
        const d: Omit<Digest, "linkedFrom"> = { url, final: url, host, status: "error: " + (e instanceof Error ? e.message.slice(0, 80) : String(e)) };
        return { ...d, reader: await readerOf(url, null) };
      }
      const v = judgePage({ status: got.status, finalUrl: got.finalUrl, html: got.html });
      let d: Omit<Digest, "linkedFrom"> = {
        url, status: got.status >= 400 ? `http ${got.status}` : v.kind === "ok" || v.kind === "blocked" ? String(got.status) : v.kind, rung: "plain", ...digestHtml(got.html, got.finalUrl),
      };
      // A page with under 100 characters of text is built by script: the browser reads it.
      if (got.status !== 404 && got.status !== 410 && ((d.textLen ?? 0) < 100 || v.kind !== "ok") && (await allowed(got.finalUrl))) {
        const h = await headless(got.finalUrl);
        if (h.ok) d = { url, status: "200", rung: "headless", ...digestHtml(h.html, h.finalUrl) };
        else d.status += ` (browser: ${h.why})`;
      }
      let reader = await readerOf(d.final ?? url, got.html);
      if (!reader && d.final !== url) reader = await readerOf(url, null);
      return { ...d, reader };
    },

    reader: (url) => readerOf(url, null),

    async vendorTotal(url, oracleSite) {
      const u = new URL(url);
      const wd = /^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/.exec(u.host);
      if (wd) {
        const site = u.pathname.split("/").filter(Boolean).filter((p) => !/^[a-z]{2}-[A-Z]{2}$/.test(p))[0];
        if (!site) return null;
        const body = await serial(u.host, () => postJson(`https://${u.host}/wday/cxs/${wd[1]}/${site}/jobs`, { appliedFacets: {}, limit: 2, offset: 0, searchText: "" }));
        return body && typeof body.total === "number" ? { vendor: "workday", total: body.total } : null;
      }
      let site = /\/sites\/(CX_\d+)/.exec(u.pathname)?.[1] ?? oracleSite;
      if (!site && /oraclecloud/.test(u.host) && /\/sites\//.test(u.pathname) && (await allowed(url))) {
        // A site addressed by name carries its number in the page's settings.
        const page = await serial(u.host, () => runner.http(url, { headers: { "User-Agent": USER_AGENT }, timeoutMs: 20_000 }).catch(() => null));
        site = page ? oracleSiteNumber(page.html) : null;
      }
      if (!site || !(/oraclecloud/.test(u.host) || /hcmUI|CandidateExperience/.test(u.pathname))) return null;
      const body = await serial(u.host, () => getJson(`https://${u.host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&finder=findReqs;siteNumber=${site},limit=2,offset=0`));
      const total = body?.items?.[0]?.TotalJobsCount;
      return typeof total === "number" ? { vendor: `oracle ${site}`, total } : null;
    },

    async render(url): Promise<Hub> {
      try {
        const page = await serial(new URL(url).host, () => renderAll(url, ctx(url)));
        const d = digestHtml(page.html, page.url);
        const STATIC = /\.(?:css|png|jpe?g|gif|svg|webp|woff2?|ttf|ico|mp4)(?:[?#]|$)|google-analytics|googletagmanager|doubleclick|facebook|hotjar|clarity\.ms|segment\.|sentry|newrelic|cookielaw|onetrust|cookiebot|fonts\.|gstatic|recaptcha|hs-scripts|hubspot|linkedin|tiktok|snapchat|twitter|youtube|vimeo|cloudflareinsights|datadog|intercom|zendesk/i;
        const links: [string, string][] = [];
        for (const [t, h] of page.links) if (!links.some(([, x]) => x === h)) links.push([t, h]);
        return {
          url, final: page.url, status: "200", title: d.title, text: d.text, links: links.slice(0, 200), buttons: page.buttons.slice(0, 40),
          network: [...new Set(page.network.filter((u) => /^https?:/.test(u) && !STATIC.test(u)))].slice(0, 80), html: page.html.slice(0, 2_000_000),
        };
      } catch (e) {
        return { url, final: url, status: "render error: " + (e instanceof Error ? e.message : String(e)).slice(0, 100), links: [], buttons: [], network: [] };
      }
    },

    async json(url) {
      if (!(await allowed(url))) return null;
      return serial(new URL(url).host, () => getJson(url));
    },
  };
}

// What one page's text may hold for a description: a long list fits, a whole site's dump does not.
const READ_TEXT = 60_000;
const entities = (s: string) =>
  s.replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const readOf = (url: string, final: string, html: string, fetches: number): Read => ({
  kind: "read", url, final, fetches,
  title: entities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 150),
  text: entities(visibleText(html)).slice(0, READ_TEXT),
});

// The web a description is looked up on (describe.ts): the same paced search, and a page read whole, with robots
// honoured and LinkedIn never opened. A page with under 100 characters of text is built by script: the browser reads
// it when `browser` allows a second request.
export function liveSources(runner: Runner): SourceWeb {
  return {
    search: (query) => searchWeb(query, runner),
    async read(url, browser) {
      const unread = (why: string, fetches: number): Read => ({ kind: "unread", url, why, fetches });
      if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return unread("not a web address", 0);
      if (/(?:^|\.)linkedin\./i.test(new URL(url).hostname)) return unread("LinkedIn is read only through its own queue", 0);
      // A robots.txt that could not be loaded is neither a yes nor a no: the page is not opened this time, and it is said
      // as that, not as a refusal. Nothing is kept, so the next description asks again.
      const robots = await checkRobots(url, runner);
      if (robots.kind === "disallowed") return unread("robots.txt", 0);
      if (robots.kind !== "allowed") return unread(unconfirmedError(robots.kind === "unconfirmed" ? robots.reason : robots.message), 0);
      let got: { status: number; finalUrl: string; html: string };
      try {
        const p = await runner.http(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" }, timeoutMs: 20_000 });
        got = { status: p.status ?? 0, finalUrl: p.finalUrl || url, html: p.html.slice(0, 3_000_000) };
      } catch (e) {
        return unread(e instanceof Error ? e.message.slice(0, 80) : String(e), 1);
      }
      if (got.status >= 400) return unread(`http ${got.status}`, 1);
      const plain = readOf(url, got.finalUrl, got.html, 1);
      if (plain.kind !== "read" || plain.text.length >= 100 || !browser) return plain;
      // The browser opens the page only when robots.txt allows it there; one that holds it back sends no second request.
      const robotsThere = robotsOnce(got.finalUrl, runner);
      if ((await robotsThere()).kind !== "allowed") return plain;
      const h = await attempt("headless", got.finalUrl, { runner, sessionPrefix: "describe", robots: robotsThere });
      return h.kind === "ok" ? readOf(url, h.finalUrl || got.finalUrl, h.html, 2) : { ...plain, fetches: 2 };
    },
  };
}

type Json = Record<string, any> | null;
async function getJson(url: string): Promise<Json> {
  try {
    const r = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    return r.ok ? ((await r.json()) as Json) : null;
  } catch {
    return null;
  }
}
async function postJson(url: string, body: unknown): Promise<Json> {
  try {
    const r = await fetch(url, { method: "POST", headers: { "User-Agent": USER_AGENT, Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    return r.ok ? ((await r.json()) as Json) : null;
  } catch {
    return null;
  }
}
