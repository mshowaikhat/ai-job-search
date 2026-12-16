// Which rung of the ladder reads a page, decided in one place. The cheap rung goes first (a plain fetch), and a page
// that loads but lacks what the reader came for (a job list, a posting) fills in with JavaScript, so the next rung
// opens it in the headless browser. Every rung's outcome is recorded as a reason, so the source run
// can say what was tried and why it climbed. The rung that worked is handed back, for the caller to remember: the
// next read of the same company starts there.
import { allowedDespiteRobots, attempt, robotsOnce, RUNG_ORDER, unconfirmedError, type Outcome, type RobotsOverride, type Rung, type Runner } from "./ladder.ts";

// What happened on one rung.
//   found       the page held what the reader came for.
//   empty       the page loaded here without it. On a plain fetch that means the page fills in with JavaScript.
//   blocked     the site refused this rung (a status, a firewall page, an empty shell).
//   failed      this rung could not load the page.
//   captcha     a human check: the climb ends and the page goes to the person.
//   needs_visible the page checks for a real browser in the background and nothing asks a person to act: it passes
//               in a window they can see, so the climb goes on to that rung when it is allowed.
//   robots      robots.txt asks tools to stay out of a browser rung: the climb ends.
//   not_allowed the climb would go on to the visible window, and the person has not allowed one.
export const STEP_CODES = ["found", "empty", "blocked", "failed", "captcha", "needs_visible", "robots", "not_allowed"] as const;
export type StepCode = (typeof STEP_CODES)[number];
export type RungStep = { rung: Rung; code: StepCode; detail?: string };

// How a page was read: the rung the climb began on (and whether that was the rung that worked last time) and each
// rung's outcome after it. `pages` and `claimed` come from reading a list page by page (list.ts).
export type ReadHow = {
  // Set when an ats-search reader read the board and no page was opened: the vendor it reads.
  reader?: string;
  start: Rung;
  remembered: boolean;
  steps: RungStep[];
  pages?: number;
  // The total the page itself states ("We found 25 jobs"), when it states one.
  claimed?: number | null;
  // Why the list may be longer than what was read: the page says it lists more, or the page budget ran out (`partial`);
  // or it listed a round number of jobs with no stated total (`round`).
  capped?: "partial" | "round" | null;
  // What the job pages added to the list (fill.ts): pages opened, postings that gained their text, postings that
  // gained a place, and worth-a-look postings left for later.
  filled?: { tried: number; text: number; place: number; skipped: number };
  // Set when the list was asked for the user's places only (a job system's filter): every job on it is in one of them,
  // and the jobs of other places were never read, so a change of places reaches it at its next look.
  places?: "asked";
  // Set when the page lists no jobs and says so ("Sorry, no posted jobs yet"): an empty list right now, not a page whose
  // list was not found.
  empty?: true;
  // Set when a list a plain request read as empty check after check was looked for again from the careers link through
  // the hidden browser (discover/company.ts EMPTY_LOOKS): how many jobs that look found.
  lookedAgain?: { jobs: number };
  // Set when robots.txt asked tools to stay out of the page and it was read anyway, because the person allowed it:
  // `by` says where (the Settings switch, or this company), `reason` is what robots.txt said.
  robots?: { by: "settings" | "company"; reason: string };
  // Set when LinkedIn was read beside the careers page (source_choice.ts): what the page said when it failed (null
  // when it loaded), how many postings LinkedIn gave, and what LinkedIn said when it failed (null when it answered).
  linkedin?: { careers: string | null; found: number; error: string | null };
};

export type ReadOptions = {
  runner: Runner;
  // The highest rung the person allows.
  maxRung: Rung;
  profileDir?: string;
  sessionPrefix?: string;
  robotsOverride?: RobotsOverride;
  // The rung that worked last time for this page's company; the climb begins there.
  start?: Rung | null;
  // Whether a loaded page holds what the reader came for.
  worth: (page: { html: string; finalUrl: string; rung: Rung }) => boolean;
  // Whether a rung's failure is an answer that ends the climb (a job page's 404), when the reader has one.
  settles?: (out: Outcome) => boolean;
};

export type PageRead = {
  outcome: Outcome;
  // The rung that held what was wanted; null when none did.
  found: Rung | null;
  how: ReadHow;
};

type Ok = Extract<Outcome, { kind: "ok" }>;

// The rungs the person allows, the remembered one first and then the rest from the cheapest up. The remembered rung is
// tried first because the page needed it before; when it fails the cheaper rungs get their turn.
export function rungOrder(maxRung: Rung, start: Rung | null | undefined): Rung[] {
  const allowed = RUNG_ORDER.slice(0, RUNG_ORDER.indexOf(maxRung) + 1);
  return start && allowed.includes(start) ? [start, ...allowed.filter((r) => r !== start)] : [...allowed];
}

export async function readPage(url: string, opts: ReadOptions): Promise<PageRead> {
  const ctx = {
    runner: opts.runner,
    profileDir: opts.profileDir,
    sessionPrefix: opts.sessionPrefix,
    robots: robotsOnce(url, opts.runner),
    robotsOverride: opts.robotsOverride,
  };
  // A page the person allowed reading despite its robots.txt starts at the hidden browser, unless the rung that worked
  // last time was already a browser.
  const allowed = await allowedDespiteRobots(url, ctx);
  const start = allowed && (!opts.start || opts.start === "plain") ? "headless" : opts.start;
  const order = rungOrder(opts.maxRung, start);
  const how: ReadHow = { start: order[0]!, remembered: !!opts.start && order[0] === opts.start, steps: [] };
  const by = opts.robotsOverride?.covers === "all" ? "settings" : "company";
  // The page that loaded but held nothing wanted: kept, so a list that is empty reads as empty, not as an error.
  let loaded: Ok | undefined;
  let last: Outcome | undefined;
  for (const rung of order) {
    const out = await attempt(rung, url, ctx);
    last = out;
    if ("robotsOverridden" in out && out.robotsOverridden) how.robots = { by, reason: out.robotsOverridden.reason };
    if (out.kind === "ok") {
      if (opts.worth(out)) {
        how.steps.push({ rung, code: "found", ...(how.robots && { detail: "read although robots.txt asks tools to stay out, as the user allowed" }) });
        return { outcome: out, found: rung, how };
      }
      how.steps.push({ rung, code: "empty" });
      loaded ??= out;
      continue;
    }
    if (out.kind === "captcha") {
      how.steps.push({ rung, code: "captcha", detail: out.url });
      return { outcome: out, found: null, how };
    }
    // A check run in the background passes in the visible window, so the climb goes on to it when it is allowed.
    if (out.kind === "needs_visible") {
      how.steps.push({ rung, code: "needs_visible", detail: out.url });
      continue;
    }
    if (out.kind === "robots_disallowed") {
      how.steps.push({ rung, code: "robots", detail: out.reason });
      return { outcome: out, found: null, how };
    }
    // Not a refusal and not an empty page: the browser rung did not open, so the climb says so rather than read as "no jobs".
    if (out.kind === "robots_unconfirmed") {
      how.steps.push({ rung, code: "failed", detail: unconfirmedError(out.reason) });
      return { outcome: out, found: null, how };
    }
    how.steps.push({ rung, code: out.kind === "blocked" ? "blocked" : "failed", detail: out.kind === "blocked" ? `${out.reason}${out.status ? ` ${out.status}` : ""}` : out.message });
    if (opts.settles?.(out)) return { outcome: out, found: null, how };
  }
  if (opts.maxRung !== "visible") how.steps.push({ rung: "visible", code: "not_allowed" });
  return { outcome: loaded ?? last!, found: null, how };
}

// Why the page was read the way it was, in the few words the Companies screen has: through which kind of rung, and what
// led there. Null when no rung held what was wanted.
//   first      the first rung tried did it (the plain fetch, or the one that worked last time)
//   remembered the rung that worked last time did it again
//   needs_js   an earlier plain fetch loaded the page without the content, so it was opened in a browser
//   refused    an earlier rung was refused or failed
export type Via = "reader" | "plain" | "browser" | "window";
export type ViaWhy = "first" | "remembered" | "needs_js" | "refused";
export function howOf(how: ReadHow): { via: Via; why: ViaWhy } | null {
  if (how.reader) return { via: "reader", why: "first" };
  const at = how.steps.findIndex((s) => s.code === "found");
  if (at < 0) return null;
  const rung = how.steps[at]!.rung;
  const via: Via = rung === "plain" ? "plain" : rung === "headless" ? "browser" : "window";
  const before = how.steps.slice(0, at);
  const why: ViaWhy =
    before.length === 0 ? (how.remembered ? "remembered" : "first")
    : before.some((s) => s.rung === "plain" && s.code === "empty") ? "needs_js"
    : "refused";
  return { via, why };
}
