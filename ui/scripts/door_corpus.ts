// The door corpus: real careers sites saved as discovery read them, with the register-interest doors a person would want
// on each, labelled by hand. It measures door finding offline, and captures the sites again from the web.
//
//   bun scripts/door_corpus.ts capture [--sites <file>] [--only <name>] [--parallel 4]
//   bun scripts/door_corpus.ts fill
//   bun scripts/door_corpus.ts report
//
// capture runs discovery on each site with the hidden browser (the rung the app reads with), records every page it read
// and every door-like link's page, and writes them trimmed under the corpus folder (CORPUS below), one folder per site. A site's `want`
// (the hand labels) is kept across captures. fill opens the links door finding now opens that a saved site lacks, and
// adds their pages, so a change in what door finding opens is measured on the same saved sites. report prints precision
// and recall by site.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isAtsHost, type Method } from "../server/discover/ats.ts";
import { discover, siteDoors, siteOf } from "../server/discover/discover.ts";
import { doorLinks, interestOn, isInterest, isListPage, type Door, type Opened, type Program, type SeenPage } from "../server/discover/doors.ts";
import { jobLinks, jobUrl, visibleText } from "../server/fetch/detect.ts";
import { climb, systemRunner, type Runner } from "../server/fetch/ladder.ts";

// The corpus is copies of other companies' pages, about 11 MB, so it is kept out of the repository: DOOR_CORPUS names
// the folder that holds it. Without it the corpus test is skipped and `capture` writes here.
export const CORPUS = process.env.DOOR_CORPUS || join(import.meta.dir, "..", "test", "fixtures", "doors", "corpus");

// A door a person would want: a form (its page) or a mailbox (mailto:<address>). `also` holds other addresses of the
// same form (a redirect, a language copy).
export type Want = { how: "form" | "mailbox"; url: string; program: Program; why: string; also?: string[] };
type SavedPage = { url: string; file: string };
export type CorpusSite = {
  name: string;
  start: string;
  captured: string;
  method: Method;
  pages: SavedPage[];
  // Each door-like link's page as the ladder opened it, or null when it did not open.
  opened: Record<string, SavedPage | null>;
  want: Want[];
  // Doors that are neither wanted nor wrong: found or not, they do not count.
  fine?: string[];
  notes?: string;
  // Captured and labelled after the rules were settled, and measured before any change: sites the rules were not tuned on.
  heldOut?: boolean;
};

export type Loaded = { dir: string; site: CorpusSite; pages: SeenPage[]; open: (url: string) => Promise<Opened>; misses: string[] };

export function loadSite(dir: string): Loaded {
  const site = JSON.parse(readFileSync(join(dir, "site.json"), "utf8")) as CorpusSite;
  const page = (p: SavedPage) => ({ finalUrl: p.url, html: readFileSync(join(dir, p.file), "utf8") });
  const misses: string[] = [];
  return {
    dir, site, misses, pages: site.pages.map(page),
    open: async (url) => {
      if (!(url in site.opened)) {
        misses.push(url);
        return null;
      }
      const saved = site.opened[url];
      return saved ? page(saved) : null;
    },
  };
}

export const loadCorpus = (root = CORPUS): Loaded[] =>
  readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(root, e.name, "site.json"))).map((e) => loadSite(join(root, e.name)));

const norm = (url: string) => {
  if (url.startsWith("mailto:")) return url.toLowerCase();
  const u = new URL(url);
  u.hash = "";
  return (u.origin + u.pathname.replace(/\/+$/, "") + u.search).toLowerCase();
};

export type Scored = { name: string; wanted: number; found: Door[]; right: Door[]; wrong: Door[]; missed: Want[]; misses: string[] };

// Door finding over one saved site, scored against its labels. Only register-interest doors (forms and mailboxes) count.
export function score(l: Loaded, found: readonly Door[]): Scored {
  const interest = found.filter(isInterest);
  const urls = (w: Want) => [w.url, ...(w.also ?? [])].map(norm);
  const matches = (d: Door, w: Want) => d.how === w.how && urls(w).includes(norm(d.url));
  const fine = new Set((l.site.fine ?? []).map(norm));
  return {
    name: l.site.name, wanted: l.site.want.length, found: interest, misses: l.misses,
    right: interest.filter((d) => l.site.want.some((w) => matches(d, w))),
    wrong: interest.filter((d) => !l.site.want.some((w) => matches(d, w)) && !fine.has(norm(d.url))),
    missed: l.site.want.filter((w) => !interest.some((d) => matches(d, w))),
  };
}

export const measureSite = async (l: Loaded, find = async (x: Loaded) => (await siteDoors(x.pages, x.site.method, x.open)).doors): Promise<Scored> => score(l, await find(l));

// Precision counts doors (two copies of one form in two languages are two right doors); recall counts the wanted doors
// found at least once.
export function totals(rows: readonly Scored[]) {
  const right = rows.reduce((t, r) => t + r.right.length, 0);
  const wrong = rows.reduce((t, r) => t + r.wrong.length, 0);
  const wanted = rows.reduce((t, r) => t + r.wanted, 0);
  const got = rows.reduce((t, r) => t + r.wanted - r.missed.length, 0);
  return { right, wrong, wanted, got, precision: right + wrong ? right / (right + wrong) : 1, recall: wanted ? got / wanted : 1 };
}

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const cell = (ds: readonly { how: string; url: string }[]) => ds.map((d) => `${d.how} ${d.url}`).join("<br>") || "";

export function table(rows: readonly Scored[]): string {
  const t = totals(rows);
  return [
    `Precision ${pct(t.precision)} (${t.right} right, ${t.wrong} wrong). Recall ${pct(t.recall)} (${t.got} of ${t.wanted} wanted).`,
    "",
    "| Site | Wanted | Right | Wrong | Missed |",
    "|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.name} | ${r.wanted} | ${cell(r.right)} | ${cell(r.wrong)} | ${cell(r.missed)} |`),
  ].join("\n");
}

// ---- Capture ----

// What a page keeps in the corpus: the markup door finding and list detection read (links, buttons, forms and their
// fields, text, the title, a footer), without scripts, styles, images or the attributes nothing reads. Scripts go by the
// same pattern visibleText uses (detect.ts), so text a script leaves behind in the page stays as the app sees it.
const KEEP_ATTRS = /^(?:href|type|name|id|placeholder|aria-label|method|action|data-href|data-url|data-cfemail|onclick|role|title|lang|dir)$/i;
export function trim(html: string, keepScripts = false): string {
  const sso = /["']ssoCompanyId["']\s*:\s*["'][A-Za-z0-9_-]+["']/.exec(html)?.[0];
  const kept = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(keepScripts ? /<(style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi : /<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(iframe|picture|video|canvas)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<!doctype[^>]*>|<\/?(?:html|head|body)\b[^>]*>/gi, "")
    .replace(/<(?:img|link|meta|source|path|br)\b[^>]*>/gi, (m) => (/^<br/i.test(m) ? "<br>" : ""))
    .replace(/<([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g, (_, tag: string, attrs: string, self: string) => {
      const names = [...attrs.matchAll(/([^\s=>\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)].filter(([, n]) => KEEP_ATTRS.test(n!)).map(([x]) => x);
      return `<${tag}${names.length ? ` ${names.join(" ")}` : ""}${self ? " /" : ""}>`;
    })
    .replace(/<(div|span|section)>\s*<\/\1>/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n");
  return `<html><body>\n${sso ? `<script>{${sso}}</script>\n` : ""}${kept.trim()}\n</body></html>\n`;
}

// What door finding reads of a page, to check that trimming kept it.
const reading = (html: string, url: string) =>
  JSON.stringify([interestOn(html, url), doorLinks(html, url, () => true), isListPage(html, url), jobLinks(html, url).size, visibleText(/<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? "")]);

// The page as saved: trimmed, or trimmed with its scripts kept when door finding reads markup inside them (the app's
// patterns read the page's source, scripts and all), or whole when neither trim keeps what door finding reads. Line ends
// are written as a newline, so a patch carries the page as it is.
export function keptPage(raw: string, url: string): string {
  const html = raw.replace(/\r\n?/g, "\n");
  const want = reading(raw, url);
  return [trim(html), trim(html, true), html].find((t) => reading(t, url) === want) ?? raw;
}

// A runner that records each page it fetched, by rung and the URL asked for.
function recording(): { runner: Runner; page: (rung: string, url: string) => SeenPage | undefined } {
  const pages = new Map<string, SeenPage>();
  const current = new Map<string, string>();
  const runner: Runner = {
    async exec(cmd, timeoutMs) {
      const proc = await systemRunner.exec(cmd, timeoutMs);
      if (cmd[0] === "agent-browser") {
        const session = cmd[cmd.indexOf("--session") + 1]!;
        if (cmd.includes("open")) current.set(session, cmd.at(-1)!);
        if (cmd.includes("eval")) {
          try {
            const page = JSON.parse(JSON.parse(proc.stdout).data.result) as { url: string; html: string };
            pages.set(`headless ${current.get(session)}`, { finalUrl: page.url, html: page.html });
          } catch {}
        }
      }
      return proc;
    },
    async http(url, init) {
      const page = await systemRunner.http(url, init);
      pages.set(`plain ${url}`, { finalUrl: page.finalUrl, html: page.html });
      return page;
    },
    daemonPid: (s) => systemRunner.daemonPid(s),
  };
  return { runner, page: (rung, url) => pages.get(`${rung} ${url}`) };
}

// Links worth saving the page of beyond the ones door finding opens today: any whose words or address could name a way
// to register interest, so a change in what door finding opens still finds the page in the corpus.
const DOORISH = /talent|network|communit|interest|general|\bcv\b|resume|join|intern|graduate|early|student|future|profile|apply|application|تدريب|خريج|مواهب|سير|انضم|اهتمام|تمهير|طلاب|توظيف|قدم/i;
const MAX_EXTRA = 10;

function linksToSave(pages: readonly SeenPage[]): string[] {
  const sites = new Set(pages.map((p) => siteOf(new URL(p.finalUrl).hostname)));
  const allowed = (u: URL) => sites.has(siteOf(u.hostname)) || isAtsHost(u.hostname);
  const doors = pages.flatMap((p) => doorLinks(p.html, p.finalUrl, allowed).map((l) => l.url));
  const read = new Set(pages.map((p) => p.finalUrl));
  const extra: string[] = [];
  for (const p of pages) {
    for (const [, tag, inner] of p.html.matchAll(/<(a\b[^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
      const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag!)?.[1];
      if (!href || /^(?:#|mailto:|tel:|javascript:)/i.test(href)) continue;
      let u: URL;
      try {
        u = new URL(href.replace(/&amp;/g, "&"), p.finalUrl);
      } catch {
        continue;
      }
      u.hash = "";
      const label = visibleText(inner!);
      if (!/^https?:$/.test(u.protocol) || !allowed(u) || jobUrl(u.href, p.finalUrl) || label.length > 80) continue;
      if (DOORISH.test(label) || DOORISH.test(decodeURIComponent(u.pathname))) extra.push(u.href);
    }
  }
  return [...new Set([...doors, ...extra.slice(0, MAX_EXTRA * 3)])].filter((u) => !read.has(u)).slice(0, doors.length + MAX_EXTRA);
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function capture(site: { name: string; start: string }, i: number): Promise<string> {
  const dir = join(CORPUS, slug(site.name));
  const before = existsSync(join(dir, "site.json")) ? (JSON.parse(readFileSync(join(dir, "site.json"), "utf8")) as CorpusSite) : null;
  const rec = recording();
  const d = await discover({ url: site.start }, { runner: rec.runner, maxRung: "headless", sessionPrefix: `corpus-${i}` });
  const pages = d.trail.filter((s) => s.result === "ok").flatMap((s) => rec.page(s.rung!, s.url) ?? []);
  // A site that answered no page from here (a bot check, robots.txt, a timeout) keeps what was saved before.
  if (pages.length === 0) return `${site.name}: no page read (${d.trail.map((s) => s.note ?? s.result).join("; ")})`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const save = (p: SeenPage): SavedPage => {
    const file = `${String(++n).padStart(2, "0")}.html`;
    writeFileSync(join(dir, file), keptPage(p.html, p.finalUrl));
    return { url: p.finalUrl, file };
  };
  const saved = pages.map(save);
  const opened: Record<string, SavedPage | null> = {};
  for (const url of linksToSave(pages)) {
    const out = await climb(url, { runner: rec.runner, maxRung: "headless" });
    opened[url] = out.kind === "ok" ? save({ finalUrl: out.finalUrl || url, html: out.html }) : null;
  }
  const entry: CorpusSite = {
    name: site.name, start: site.start, captured: new Date().toISOString().slice(0, 10), method: d.method, pages: saved, opened,
    want: before?.want ?? [], ...(before?.fine && { fine: before.fine }), ...(before?.notes && { notes: before.notes }), ...(before?.heldOut && { heldOut: true }),
  };
  writeFileSync(join(dir, "site.json"), `${JSON.stringify(entry, null, 1)}\n`);
  return `${site.name}: ${saved.length} pages, ${Object.keys(opened).length} links (${Object.values(opened).filter(Boolean).length} opened), method ${d.method.kind}`;
}

// Adds to each saved site the pages of the links door finding opens today and the site lacks, until none is missing.
async function fill(): Promise<string[]> {
  const out: string[] = [];
  for (const l of loadCorpus()) {
    const added: string[] = [];
    for (let round = 0; round < 3; round++) {
      l.misses.length = 0;
      await siteDoors(l.pages, l.site.method, l.open);
      const missing = [...new Set(l.misses)];
      if (!missing.length) break;
      let n = readdirSync(l.dir).filter((f) => f.endsWith(".html")).length;
      for (const url of missing) {
        const page = await climb(url, { runner: systemRunner, maxRung: "headless" });
        if (page.kind !== "ok") {
          l.site.opened[url] = null;
          continue;
        }
        const file = `${String(++n).padStart(2, "0")}.html`;
        writeFileSync(join(l.dir, file), keptPage(page.html, page.finalUrl || url));
        l.site.opened[url] = { url: page.finalUrl || url, file };
        added.push(url);
      }
      writeFileSync(join(l.dir, "site.json"), `${JSON.stringify(l.site, null, 1)}\n`);
    }
    if (added.length) out.push(`${l.site.name}: added ${added.join(", ")}`);
  }
  return out;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { sites: { type: "string", default: join(CORPUS, "sites.json") }, only: { type: "string" }, parallel: { type: "string", default: "4" } },
  });
  if (positionals[0] === "capture") {
    const sites = (JSON.parse(readFileSync(values.sites, "utf8")) as { name: string; start: string }[]).filter((s) => !values.only || s.name === values.only);
    let next = 0;
    await Promise.all(Array.from({ length: Number(values.parallel) }, async () => {
      while (next < sites.length) {
        const i = next++;
        console.log(await capture(sites[i]!, i).catch((e: unknown) => `${sites[i]!.name}: failed ${String(e)}`));
      }
    }));
    return;
  }
  if (positionals[0] === "fill") {
    console.log((await fill()).join("\n") || "nothing missing");
    return;
  }
  const corpus = loadCorpus();
  const rows = await Promise.all(corpus.map((l) => measureSite(l)));
  const held = (yes: boolean) => rows.filter((_, i) => !!corpus[i]!.site.heldOut === yes);
  console.log(`## Tuned on (${held(false).length} sites)\n\n${table(held(false))}\n\n## Held out (${held(true).length} sites)\n\n${table(held(true))}`);
}

if (import.meta.main) await main();
