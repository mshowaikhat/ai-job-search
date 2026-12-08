// The careers corpus: what the careers finder (server/discover/careers.ts) saw on real companies, with the AI's steps
// and the right page for each, so a change to the finder's check is measured offline on the same pages.
//
//   bun scripts/careers_corpus.ts build <prototype runs folder> <prototype page cache> <truth folder>
//   bun scripts/careers_corpus.ts record [--only <company>]   fills pages the check asks for that the corpus lacks, from the web
//   bun scripts/careers_corpus.ts replay [--only <company>]   offline: the finder with the recorded AI, scored
//
// It is copies of other companies' pages and the owner's own follow list, so it is kept out of the repository:
// CAREERS_CORPUS names the folder. Without it the corpus test is skipped.
//
// The folder holds `companies.jsonl` (per company: its country, the right page, the AI's recorded searches, opens and
// answer, and the measured prototype's outcome) and `pages/`, one JSON file per page digest, reader answer, search,
// rendered page, job-system total or job data, named `<kind>-<sha1 of its key, 16 hex>.json`.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { matchUrl } from "../server/discover/ats.ts";
import { findCareersPage, judgePage, session, type Ask, type Found, stateOf } from "../server/discover/careers.ts";
import { sameBoard, type Hub, type SearchOut, type Web } from "../server/discover/careers_check.ts";
import { type Digest, norm, onePosting, type ReaderAnswer } from "../server/discover/careers_digest.ts";
import { liveWeb } from "../server/discover/careers_web.ts";
import { systemRunner } from "../server/fetch/ladder.ts";

export const CORPUS = process.env.CAREERS_CORPUS ?? "";

export type Truth = { truth: string; also: string[] };
export type Recorded = { searches: string[]; opens: string[]; answer: string | null; byScript: boolean };
export type Prototype = { url: string | null; sure: boolean; tie: string | null; confirm: string | null };
export type CorpusCompany = { company: string; group: string; country: string } & Truth & { recorded: Recorded; prototype: Prototype };

const key = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

export function loadCorpus(dir = CORPUS): CorpusCompany[] {
  return readFileSync(join(dir, "companies.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as CorpusCompany);
}

// The web as the corpus recorded it. A page it lacks is read from `live` and kept when one is given; otherwise it reads
// as missing, which the check treats like a page that did not load.
export function recordedWeb(dir = CORPUS, live: Web | null = null): Web & { missed: string[] } {
  const pages = join(dir, "pages");
  const missed: string[] = [];
  const read = <T>(kind: string, id: string): T | undefined => {
    const f = join(pages, `${kind}-${key(id)}.json`);
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T) : undefined;
  };
  const keep = (kind: string, id: string, v: unknown) => writeFileSync(join(pages, `${kind}-${key(id)}.json`), JSON.stringify(v ?? { none: true }));
  const unwrap = <T>(v: T | { none: true } | undefined) => (v && typeof v === "object" && "none" in v ? null : v) as T | null | undefined;
  async function either<T>(kind: string, id: string, fetch: (() => Promise<T>) | null, fallback: T, store = (v: T) => true): Promise<T> {
    const hit = unwrap(read<T>(kind, id));
    if (hit !== undefined) return hit as T;
    missed.push(`${kind} ${id}`);
    if (!fetch) return fallback;
    const v = await fetch();
    if (store(v)) keep(kind, id, v);
    return v;
  }
  const missing = (url: string): Omit<Digest, "linkedFrom"> => ({ url, final: url, host: new URL(url).host, status: "not in corpus" });
  return {
    missed,
    search: (q) => either<SearchOut>("search", q, live && (() => live.search(q)), { kind: "refused", why: "not in corpus" }, (v) => v.kind !== "refused"),
    page: (url, browser) => either(browser ? "digestB" : "digest", url, live && (() => live.page(url, browser)), missing(url), (d) => !/^host limit/.test(d.status)),
    reader: (url) => {
      const m = matchUrl(url);
      if (m?.kind !== "reader") return Promise.resolve(null);
      return either<ReaderAnswer | null>("reader", `${m.vendor}:${m.board}`, live && (() => live.reader(url)), null);
    },
    vendorTotal: (url, site) => either("vendor", `${url}|${site ?? ""}`, live && (() => live.vendorTotal(url, site)), null),
    render: async (url) => {
      const hit = read<Hub>("hub", url) ?? read<Hub>("hubfail", url);
      if (hit) return hit;
      missed.push(`hub ${url}`);
      const failed: Hub = { url, final: url, status: "not in corpus", links: [], buttons: [], network: [] };
      if (!live) return failed;
      const h = await live.render(url);
      keep(h.status === "200" ? "hub" : "hubfail", url, h);
      return h;
    },
    json: (url) => either<unknown>("json", url, live && (() => live.json(url)), null),
  };
}

// The AI as the corpus recorded it: first the searches, then the pages it opened that the script had not, as many a turn
// as a turn takes, then its answer.
export function recordedAsk(rec: Recorded, done: () => { searches: string[]; opens: string[] }): Ask {
  return async () => {
    const seen = done();
    const searches = rec.searches.filter((q) => !seen.searches.includes(q)).slice(0, 2);
    const opens = searches.length ? [] : rec.opens.filter((u) => !seen.opens.some((o) => norm(o) === norm(u))).slice(0, 3);
    const answer = searches.length || opens.length ? { action: "look", search: searches, open: opens, url: null, sure: false, reason: "recorded" } : { action: "answer", search: [], open: [], url: rec.answer, sure: true, reason: "recorded" };
    return { answer, usage: null };
  };
}

// Right when the answer is the right page: the same address, the same job-system board, or under an accepted prefix
// (`~host/path`). One posting is never the list.
export function isRight(answer: string | null, t: Truth): boolean {
  const none = t.truth === "none";
  if (answer === null) return none;
  const a = norm(decodeURIComponentSafe(answer));
  const targets = [...(none ? [] : [t.truth]), ...t.also];
  if (onePosting(answer) && !targets.some((x) => norm(x) === a)) return false;
  for (const x of targets) {
    if (x.startsWith("~")) {
      if (a.startsWith(x.slice(1).toLowerCase().replace(/^www\./, ""))) return true;
      continue;
    }
    if (norm(decodeURIComponentSafe(x)) === a) return true;
    const ma = matchUrl(answer), mx = matchUrl(x);
    if (ma?.kind === "reader" && mx?.kind === "reader" && ma.vendor === mx.vendor && ma.board.toLowerCase() === mx.board.toLowerCase()) return true;
  }
  return false;
}
const decodeURIComponentSafe = (u: string) => {
  try {
    const x = new URL(u);
    return x.origin + decodeURIComponent(x.pathname) + x.search;
  } catch {
    return u;
  }
};

// The outcome the measured prototype reached, in the finder's words.
export const prototypeOutcome = (p: Prototype) => stateOf(p, { refused: false });
export const sameOutcome = (f: Pick<Found, "outcome" | "url">, p: Prototype) =>
  f.outcome === prototypeOutcome(p) && (f.url === p.url || (!!f.url && !!p.url && (norm(f.url) === norm(p.url) || sameBoard(f.url, p.url))));

// One company through the finder with the recorded AI.
export async function replayOne(c: CorpusCompany, web: Web): Promise<Found> {
  const s = session(c.company, c.country, web);
  const ask = recordedAsk(c.recorded, () => ({ searches: s.ctx.ev.searches.map((x) => x.query), opens: s.ctx.ev.digests.map((d) => d.url) }));
  const f = await findCareersPage(c.company, { web, country: c.country, ask }, s);
  if (f.kind === "found") return f.found;
  return judgePage(f.session, c.prototype.url ?? "", { cap: true, from: "discovery" });
}

export type Scored = { company: string; group: string; found: Found; right: boolean; same: boolean; prototype: Prototype };
export async function replayAll(web: Web, only?: string): Promise<Scored[]> {
  const out: Scored[] = [];
  for (const c of loadCorpus()) {
    if (only && c.company !== only) continue;
    const found = await replayOne(c, web);
    out.push({ company: c.company, group: c.group, found, right: isRight(found.url, c), same: sameOutcome(found, c.prototype), prototype: c.prototype });
  }
  return out;
}

// ---------- build ----------

function build(runsDir: string, cacheDir: string, truthDir: string) {
  const out = CORPUS;
  mkdirSync(join(out, "pages"), { recursive: true });
  for (const f of readdirSync(cacheDir)) if (!f.startsWith("robots-")) copyFileSync(join(cacheDir, f), join(out, "pages", f));
  const truth = new Map<string, { group: string; country: string } & Truth>();
  for (const file of ["truth.tsv", "holdout.tsv"]) {
    const [, ...rows] = readFileSync(join(truthDir, file), "utf8").trim().split(/\r?\n/);
    for (const r of rows) {
      const [company, group, country, t, also] = r.split("\t");
      truth.set(company!, { group: group!, country: country!, truth: t!, also: (also ?? "").split(/\s+/).filter(Boolean) });
    }
  }
  const lines: string[] = [];
  for (const run of ["p-hub4.jsonl", "p-hub4-hold.jsonl"]) {
    for (const l of readFileSync(join(runsDir, run), "utf8").split("\n").filter(Boolean)) {
      const r = JSON.parse(l);
      const t = truth.get(r.company)!;
      // The pass's failed renders were not cached: their outcome is in the row.
      const how: string = r.hub?.how ?? "";
      if (how.startsWith("render ") && r.url) {
        const failed: Hub = { url: r.url, final: r.url, status: how.replace(/^render /, ""), links: [], buttons: [], network: [] };
        writeFileSync(join(out, "pages", `hubfail-${key(r.url)}.json`), JSON.stringify(failed));
      }
      const c: CorpusCompany = {
        company: r.company, group: t.group, country: t.country, truth: t.truth, also: t.also,
        recorded: { searches: r.searchQueries ?? [], opens: (r.opens ?? []).map((o: { url: string }) => o.url), answer: r.ai?.url ?? null, byScript: r.by === "script" },
        prototype: { url: r.url ?? null, sure: !!r.sure, tie: r.tie ?? null, confirm: r.confirm ?? null },
      };
      lines.push(JSON.stringify(c));
    }
  }
  writeFileSync(join(out, "companies.jsonl"), lines.join("\n") + "\n");
  console.log(`${lines.length} companies, ${readdirSync(join(out, "pages")).length} pages in ${out}`);
}

function report(rows: Scored[]) {
  const sets: [string, (g: string) => boolean][] = [["the 45", (g) => g === "followed"], ["UK + DE", (g) => g === "uk" || g === "de"], ["holdout", (g) => g.startsWith("holdout")]];
  for (const [label, pick] of sets) {
    const r = rows.filter((x) => pick(x.group));
    const sure = (x: Scored) => x.found.outcome === "confirmed";
    console.log(`${label}: ${r.filter((x) => x.right && sure(x)).length} right & sure / ${r.filter((x) => x.right && !sure(x)).length} right unsure / ${r.filter((x) => !x.right && sure(x)).length} WRONG & SURE / ${r.filter((x) => !x.right && !sure(x)).length} unsure-wrong-none, held ${r.filter((x) => x.found.outcome === "held").length}`);
  }
  console.log(`same outcome as the prototype: ${rows.filter((x) => x.same).length} of ${rows.length}`);
  for (const x of rows.filter((y) => !y.same)) console.log(`  differs: ${x.company}: ${x.found.outcome} ${x.found.url} [${x.found.why.slice(-3).join("; ")}] vs prototype ${prototypeOutcome(x.prototype)} ${x.prototype.url}`);
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!CORPUS) throw new Error("set CAREERS_CORPUS to the corpus folder");
  const only = rest.includes("--only") ? rest[rest.indexOf("--only") + 1] : undefined;
  if (cmd === "build") build(rest[0]!, rest[1]!, rest[2]!);
  else if (cmd === "record" || cmd === "replay") {
    const web = recordedWeb(CORPUS, cmd === "record" ? liveWeb(systemRunner, "careers-corpus") : null);
    const rows = await replayAll(web, only);
    report(rows);
    if (web.missed.length) console.log(`${web.missed.length} lookups not in the corpus${cmd === "record" ? " (now recorded)" : ""}:\n  ${[...new Set(web.missed)].slice(0, 40).join("\n  ")}`);
  } else console.log("bun scripts/careers_corpus.ts build|record|replay");
}
