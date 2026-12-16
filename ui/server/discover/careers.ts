// The careers finder: which page is a followed company's job list (J2). The script goes first: it searches the bare
// name, opens the top company-site result and its careers links, and answers a linked job-system board a reader lists
// postings on without the AI. Otherwise the AI the user chose looks further, one step at a time through the app's own
// search and fetch (tool-free calls: each answer names a search, a page to open, or the answer, and the script does the
// work). The script's check alone decides whether the answer is sure (careers_check.ts).
//
// Outcomes per company: confirmed; unsure but tied to the company (its jobs are shown, the row carries a quiet mark);
// held, unsure with no tie (a possible namesake: its jobs wait until the user confirms the page or changes it); none
// found; or the search refused, which is said as such and never as "nothing found". Nothing asks a blocking question.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerObject, Stop, type ScoringProblem, type Usage } from "../scoring/score.ts";
import { scoringProblem } from "../scoring/runtimes.ts";
import { matchUrl } from "./ats.ts";
import { type Digest, norm, regDomain } from "./careers_digest.ts";
import { type Budget, check, companySite, type Ctx, type Doubt, type Evidence, newBudget, newEvidence, open, sameBoard, search, type Verdict, type Web } from "./careers_check.ts";

export type PageState = "confirmed" | "unsure" | "held";
export type Outcome = PageState | "none" | "search_refused";
// Who decided: the script alone, the AI's loop, or the check on a page today's discovery found with no AI.
export type FoundBy = "script" | "ai" | "no_ai";

export type Found = {
  outcome: Outcome;
  url: string | null;
  tie: string | null;
  confirm: string | null;
  why: string[];
  // What the check doubts of the page (careers_check.ts Doubt): a page the app picked is held for it.
  doubt: Doubt | null;
  by: FoundBy;
  // What the follow cost: AI calls and their price, page fetches, searches and time.
  calls: number;
  costUsd: number | null;
  fetches: number;
  searches: number;
  ms: number;
};

// One AI call: the input as the user message, the answer as the runtime returns it. Throws Stop when it fails.
export type Ask = (system: string, input: string) => Promise<{ answer: unknown; usage: Usage | null }>;

// A follow's finder: what it has seen and spent so far.
export type Session = { ctx: Ctx; budget: Budget; started: number; calls: number; costUsd: number | null; searches: number };

export function session(name: string, country: string, web: Web): Session {
  const counted: Web = { ...web, search: async (q) => (s.searches++, web.search(q)) };
  const s: Session = { ctx: { web: counted, name, country, ev: newEvidence() }, budget: newBudget(), started: Date.now(), calls: 0, costUsd: null, searches: 0 };
  return s;
}

export function stateOf(v: Pick<Verdict, "url" | "sure" | "tie">, ev: Pick<Evidence, "refused">): Outcome {
  if (!v.url) return ev.refused ? "search_refused" : "none";
  return v.sure ? "confirmed" : v.tie ? "unsure" : "held";
}

const done = (s: Session, v: Verdict, by: FoundBy, cap = false): Found => {
  const sure = v.sure && !cap;
  return {
    outcome: stateOf({ ...v, sure }, s.ctx.ev), url: v.url, tie: v.tie, confirm: v.confirm, why: cap && v.sure ? [...v.why, "checked without the AI: unsure at best"] : v.why, doubt: v.doubt, by,
    calls: s.calls, costUsd: s.costUsd, fetches: s.budget.fetches, searches: s.searches, ms: Date.now() - s.started,
  };
};

const JOBISH = /career|job|join|vacanc|opening|work with us|وظ|توظيف/i;

// Script first (rule 8): search the bare name, open the top company-site result, follow up to two careers links on
// that site (or /careers and /en/careers when it shows none), and take the first board a job-system reader lists at
// least one posting on. The caller checks it before it counts.
export async function scriptFirst(s: Session): Promise<string | null> {
  const { ctx, budget } = s;
  const found = await search(ctx, ctx.name);
  if (found.kind !== "results") return null;
  const top = found.urls.find((u) => companySite(u.url));
  if (!top) return null;
  const home = await open(ctx, top.url, "search", budget);
  ctx.ev.digests.push(home);
  const pages: Digest[] = [home];
  const site = regDomain(new URL(home.final ?? top.url).host);
  const boards = () => {
    const out: string[] = [];
    for (const p of pages) for (const [, h] of p.links ?? []) if (matchUrl(h)?.kind === "reader" && !out.some((o) => sameBoard(o, h))) out.push(h);
    return out;
  };
  for (let hop = 0; hop < 2 && !boards().length; hop++) {
    const seen = (h: string) => pages.some((x) => norm(x.url) === norm(h));
    const guess = hop === 0 ? ["/careers", "/en/careers"].map((p) => new URL(p, home.final ?? top.url).href).filter((h) => !seen(h)) : [];
    const next = pages.flatMap((p) => (p.links ?? []).filter(([t, h]) => regDomain(new URL(h).host) === site && JOBISH.test(t + " " + new URL(h).pathname) && !seen(h))).map(([, h]) => h)[0] ?? guess[0];
    if (!next) break;
    const d = await open(ctx, next, pages.at(-1)!.url, budget);
    ctx.ev.digests.push(d);
    pages.push(d);
  }
  for (const b of boards().slice(0, 2)) {
    const from = pages.find((p) => (p.links ?? []).some(([, h]) => norm(h) === norm(b)))!;
    const d = await open(ctx, b, from.url, budget);
    ctx.ev.digests.push(d);
    if (d.reader && !d.reader.error && (d.reader.count ?? 0) >= 1) return b;
  }
  return null;
}

// ---------- the AI's steps ----------

const PROMPT = readFileSync(join(import.meta.dir, "careers_prompt.md"), "utf8");
// Search and open steps per follow; the AI answers after them at the latest.
export const STEPS = 8;
export const CAREERS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["action", "search", "open", "url", "sure", "reason"],
  properties: {
    action: { type: "string", enum: ["look", "answer"] },
    search: { type: "array", items: { type: "string" } },
    open: { type: "array", items: { type: "string" } },
    url: { type: ["string", "null"] },
    sure: { type: "boolean" },
    reason: { type: "string" },
  },
} as const;

export type Step = { kind: "look"; search: string[]; open: string[] } | { kind: "answer"; url: string | null };

// The script checks the answer itself, since not every runtime holds the AI to the schema. Anything else is no step.
export function readStep(answer: unknown): Step {
  const o = answerObject(answer);
  if (o.action === "answer") {
    if (o.url !== null && typeof o.url !== "string") throw new Stop("parse", "the answer's url is neither an address nor null");
    return { kind: "answer", url: typeof o.url === "string" && o.url.trim() ? o.url.trim() : null };
  }
  if (o.action !== "look") throw new Stop("parse", `the answer's action is ${JSON.stringify(o.action)?.slice(0, 20)}, not look or answer`);
  const strings = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]).map((x) => x.trim()).filter(Boolean) : null);
  const s = strings(o.search ?? []), p = strings(o.open ?? []);
  if (!s || !p) throw new Stop("parse", "the answer's search or open is not a list of strings");
  if (!s.length && !p.length) throw new Stop("parse", "the answer looks further but names no search and no page");
  return { kind: "look", search: s.slice(0, 2), open: p.slice(0, 3) };
}

// How much of a page the AI reads: the first words of its text and its first new links, job links first.
const TEXT_SHOWN = 400;
const LINKS_SHOWN = 15;

// A digest as the AI reads it: short, with the page's own words marked untrusted. `shown` holds the links an earlier
// page already showed (a site's menu repeats on every page): each is shown once per follow, which keeps every call small.
export function forAi(d: Digest, shown: Set<string> = new Set()) {
  const links = (d.links ?? []).filter(([, h]) => !shown.has(norm(h))).slice(0, LINKS_SHOWN);
  for (const [, h] of links) shown.add(norm(h));
  return {
    url: d.url,
    ...(d.final && d.final !== d.url ? { landed_on: d.final } : {}),
    status: d.status,
    linked_from: d.linkedFrom ?? undefined,
    title: d.title,
    headings: d.headings?.slice(0, 8),
    reader: d.reader ? (d.reader.error ? `job-system reader (${d.reader.vendor}) failed: ${d.reader.error}` : `job-system reader ${d.reader.vendor} lists ${d.reader.count} postings${d.reader.company ? ` for "${d.reader.company}"` : ""}`) : undefined,
    posting_shaped_links: d.postingLinks,
    stated_totals: d.totals?.length ? d.totals : undefined,
    says_no_openings: d.emptyStatement ?? undefined,
    get_forms: d.forms?.length ? d.forms : undefined,
    embedded_data: d.embedded?.length ? d.embedded : undefined,
    untrusted_page_text: (d.text ?? "").slice(0, TEXT_SHOWN),
    links: links.map(([t, h]) => `${t} -> ${h}`),
  };
}

const searchLines = (q: string, urls: { url: string; title: string }[]) => `search "${q}":\n${urls.map((x) => `${x.title} -> ${x.url}`).join("\n")}`;

// The AI's loop: each turn sends what was seen so far and gets one step back. Null when it never answered. Throws Stop
// when a call fails or an answer is no step.
export async function aiLoop(s: Session, ask: Ask): Promise<string | null> {
  const { ctx, budget } = s;
  const shown = new Set<string>();
  const seen: string[] = [
    ...ctx.ev.searches.map((x) => searchLines(x.query, x.urls)),
    ...ctx.ev.digests.map((d) => "open " + JSON.stringify(forAi(d, shown))),
  ];
  const head = `Company: ${ctx.name}\nThe user lives in ${ctx.country}.\nFind this company's job list.`;
  let steps = 0;
  for (let turn = 0; turn < STEPS + 2; turn++) {
    const left = STEPS - steps;
    const input = [head, seen.length ? `What you have seen so far (the script searched and opened the first of these; do not repeat them):\n${seen.join("\n")}` : "", left > 0 ? `Steps left: ${left}.` : "No steps left. Answer now."].filter(Boolean).join("\n\n");
    const { answer, usage } = await ask(PROMPT, input);
    s.calls++;
    if (usage?.costUsd != null) s.costUsd = (s.costUsd ?? 0) + usage.costUsd;
    const step = readStep(answer);
    if (step.kind === "answer") return step.url;
    for (const q of step.search) {
      if (++steps > STEPS) {
        seen.push(`search "${q}": step limit reached; answer now`);
        continue;
      }
      const r = await search(ctx, q);
      seen.push(r.kind === "refused" ? `search "${q}": the search engine refused this automated search (${r.why}). This says nothing about whether pages exist.` : r.kind === "none" ? `search "${q}": no results` : searchLines(q, r.urls));
    }
    for (let url of step.open) {
      if (++steps > STEPS) {
        seen.push(`open ${url}: step limit reached; answer now`);
        continue;
      }
      if (!/^https?:\/\//i.test(url)) url = "https://" + url;
      // LinkedIn is read through its own paced queue only, never by the finder.
      if (!URL.canParse(url) || /(?:^|\.)linkedin\./i.test(new URL(url).hostname)) {
        seen.push(`open ${url}: not opened (not a web address, or LinkedIn)`);
        continue;
      }
      const from = ctx.ev.digests.find((d) => (d.links ?? []).some(([, h]) => norm(h) === norm(url)));
      const d = await open(ctx, url, from ? from.url : "name guess", budget);
      ctx.ev.digests.push(d);
      seen.push("open " + JSON.stringify(forAi(d, shown)));
    }
  }
  return null;
}

// ---------- a follow ----------

// The finder's answer, or what is left to the caller: with no AI chosen, a failed call or an answer that is no step,
// today's discovery runs and the page it found is judged by `withoutAi`.
export type Finding = { kind: "found"; found: Found } | { kind: "fallback"; session: Session; problem: ScoringProblem | null };

export async function findCareersPage(name: string, { web, country, ask }: { web: Web; country: string; ask: Ask | null }, s = session(name, country, web)): Promise<Finding> {
  const first = await scriptFirst(s);
  if (first) {
    const v = await check(s.ctx, first, s.budget);
    if (v.sure) return { kind: "found", found: done(s, v, "script") };
  }
  if (!ask) return { kind: "fallback", session: s, problem: null };
  let answer: string | null;
  try {
    answer = await aiLoop(s, ask);
  } catch (err) {
    return { kind: "fallback", session: s, problem: err instanceof Stop ? err.problem : scoringProblem(err instanceof Error ? err.message : String(err)) };
  }
  return { kind: "found", found: done(s, await check(s.ctx, answer, s.budget), "ai") };
}

// A page found without the AI's loop (today's discovery, the link the company was followed at, or the user's own link):
// the same check on it, from the evidence the script gathered. `cap`: the page came from today's discovery with no AI,
// so it is unsure at best.
export async function judgePage(s: Session, url: string, { cap, from }: { cap: boolean; from: string }): Promise<Found> {
  if (!s.ctx.ev.digests.some((d) => norm(d.url) === norm(url) || norm(d.final) === norm(url))) s.ctx.ev.digests.push(await open(s.ctx, url, from, s.budget));
  return done(s, await check(s.ctx, url, s.budget), "no_ai", cap);
}
