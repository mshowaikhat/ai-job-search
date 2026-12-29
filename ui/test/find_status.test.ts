// What the bar says while the app looks for jobs: one progression, sources by name, and an honest ending.
import { describe, expect, test } from "bun:test";
import type { Activity, Status } from "../src/lib/api.ts";
import { counted, message } from "../src/lib/i18n.tsx";
import { ENDED_SHOWN_MS, findView, portalName, stopWords, type Words } from "../src/shell/findStatus.ts";

const words = (lang: "en" | "ar"): Words => ({ lang, t: (key, vars) => message(lang, key, vars), count: (key, n, vars) => counted(lang, key, n, vars) });
const NOW = new Date("2026-12-02T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const status = (activity: Activity, lastRun: Status["lastRun"] = { at: ago(2 * 3_600_000), ok: true, okAt: ago(2 * 3_600_000) }) => ({ activity, lastRun }) as Status;
const en = (activity: Activity, lastRun?: Status["lastRun"]) => findView(status(activity, lastRun), NOW, words("en"));
const landed = (main = 0, lower = 0, setAside = 0, notListed = 0, unscored = 0) => ({ main, unscored, lower, setAside, notListed });
const done = (over: Partial<Extract<Activity, { phase: "done" }>>): Activity => ({
  phase: "done", at: ago(5000), ok: true, error: null, found: 0, read: 0, scored: 0, problem: null, stopped: false, remaining: 0, waitingText: 0, landed: landed(), ...over,
});

describe("idle", () => {
  test("says when it last looked, or that it never has", () => {
    expect(en({ phase: "idle" })).toEqual({ text: "Last looked 2 hours ago", tone: "plain", busy: false });
    expect(en({ phase: "idle" }, null).text).toBe("Not looked yet");
    expect(en({ phase: "idle" }, { at: ago(20_000), ok: true, okAt: ago(20_000) }).text).toBe("Looked just now");
  });

  test("a failed last look is said as a failure", () => {
    expect(en({ phase: "idle" }, { at: ago(3_600_000), ok: false, okAt: null })).toMatchObject({ text: "Last look failed 1 hour ago", tone: "error" });
  });
});

describe("a failure that can be opened", () => {
  const source = { kind: "source", source: "company:Bank AlJazira", at: ago(3_600_000), error: "no job list found after 1 page" } as const;
  const scoring = { kind: "scoring", at: ago(7_200_000), problem: "failed", error: "Not logged in" } as const;
  const withFailures = (failures: Status["failures"], lastRun: Status["lastRun"]) => ({ activity: { phase: "idle" }, lastRun, failures }) as Status;

  test("a failed look opens what failed", () => {
    const view = findView(withFailures([source], { at: ago(3_600_000), ok: false, okAt: null }), NOW, words("en"));
    expect(view).toMatchObject({ text: "Last look failed 1 hour ago", tone: "error", problems: true });
  });

  test("a look that worked but whose scoring failed says so, and opens it", () => {
    const view = findView(withFailures([scoring], { at: ago(3_600_000), ok: true, okAt: ago(3_600_000) }), NOW, words("en"));
    expect(view).toMatchObject({ text: "Scoring failed 2 hours ago", tone: "error", problems: true });
  });

  test("it clears once nothing is failing: the line is the plain 'Last looked'", () => {
    const view = findView(withFailures([], { at: ago(3_600_000), ok: true, okAt: ago(3_600_000) }), NOW, words("en"));
    expect(view).toEqual({ text: "Last looked 1 hour ago", tone: "plain", busy: false });
  });

  test("the app being closed is not something to open", () => {
    expect(findView(withFailures([source], { at: ago(1), ok: false, okAt: null }), NOW, words("en"), false).problems).toBeUndefined();
  });

  test("an ending that stopped on scoring opens it too", () => {
    const view = findView(
      { ...withFailures([scoring], { at: ago(1000), ok: true, okAt: ago(1000) }), activity: done({ ok: false, problem: "failed", error: "Not logged in" }) } as Status,
      NOW, words("en"),
    );
    expect(view).toMatchObject({ text: expect.stringContaining("signed out"), problems: true });
  });
});

describe("while it runs", () => {
  const checking = (portals: string[], companies: number, donePart = 13, of = 36): Activity => ({
    phase: "checking", done: donePart, of, portals, companies: { done: 0, of: companies }, searches: { done: donePart, of }, found: 0,
  });

  test("names the sources and counts the search under way", () => {
    expect(en(checking(["linkedin-search"], 5))).toEqual({ text: "Looking on LinkedIn and 5 companies", detail: "search 14 of 36", tone: "plain", busy: true });
    expect(en(checking(["linkedin-search"], 0)).text).toBe("Looking on LinkedIn");
    expect(en(checking([], 1)).text).toBe("Looking at 1 company");
    expect(en(checking([], 0, 0, 0))).toMatchObject({ text: "Looking for new jobs", detail: undefined });
  });

  test("the count never passes its total", () => {
    expect(en(checking(["linkedin-search"], 0, 36, 36)).detail).toBe("search 36 of 36");
  });

  test("then checks the titles no rule decided, in words of their own", () => {
    expect(en({ phase: "titles", done: 0, of: 37 })).toMatchObject({ text: "Checking job titles, 0 of 37", busy: true });
    expect(findView(status({ phase: "titles", done: 40, of: 90 }), NOW, words("ar")).text).toBe("جارٍ فحص المسميات الوظيفية، 40 من 90");
  });

  test("then reads postings, then scores k of n", () => {
    expect(en({ phase: "reading", done: 12, of: 40, fetched: 10 })).toMatchObject({ text: "Reading postings, 12 of 40", busy: true });
    expect(en({ phase: "scoring", done: 2, of: 20, scored: 2, stopping: false })).toMatchObject({ text: "Scoring 3 of 20", busy: true });
    expect(en({ phase: "scoring", done: 0, of: 0, scored: 0, stopping: false }).text).toBe("Scoring");
  });

  test("scoring can be stopped, and says when it is stopping", () => {
    expect(en({ phase: "scoring", done: 2, of: 20, scored: 2, stopping: false }).stop).toBe("ready");
    expect(en({ phase: "scoring", done: 2, of: 20, scored: 2, stopping: true })).toMatchObject({ text: "Scoring 3 of 20", busy: true, stop: "stopping" });
    expect(en({ phase: "reading", done: 1, of: 4, fetched: 1 }).stop).toBeUndefined();
  });

  test("an unknown job board keeps its own name", () => {
    expect(portalName("linkedin-search")).toBe("LinkedIn");
    expect(portalName("bayt-search")).toBe("Bayt");
  });
});

describe("how it ended", () => {
  test("says how many new jobs reached the person's list, and nothing in a hover tip", () => {
    expect(en(done({ found: 12, scored: 20, landed: landed(12) }))).toEqual({ text: "Done. 12 new jobs for you", detail: "20 scored", tone: "plain", busy: false });
    expect(en(done({ found: 1, landed: landed(1) })).text).toBe("Done. 1 new job for you");
    // Jobs the AI has still to read are said as that, never as matches and never as nothing.
    expect(en(done({ found: 6, landed: landed(0, 0, 0, 0, 6) })).text).toBe("Done. 6 new jobs, not read by the AI yet");
    // The look that found 17 jobs, none of which reached the list: where they went is the Inbox's own line.
    expect(en(done({ found: 17, landed: landed(0, 1, 10, 6) }))).toEqual({
      text: "Done. Nothing new for you", tone: "plain", busy: false,
    });
    expect(en(done({})).text).toBe("Done. No new jobs");
    expect(en(done({ scored: 1 })).text).toBe("Done. 1 job scored");
  });

  test("a stop says why, in its own words for each reason, and what is left", () => {
    const limit = en(done({ ok: false, error: "usage limit", problem: "limit", remaining: 95 }));
    expect(limit).toEqual({ text: "Scoring stopped: the AI reached its usage limit. Try again later, or choose another AI in Settings", detail: "95 still to score", tone: "error", busy: false });
    expect(en(done({ ok: false, error: "x", problem: "timeout" })).text).toContain("took too long");
    // A plain failure names its cause in plain words on the line; the AI program's last line is the detail.
    expect(en(done({ ok: false, error: "claude: 404: no such model", problem: "failed" }))).toMatchObject({
      text: "Scoring stopped: the chosen model is not available. Choose another in Settings", cause: "claude: 404: no such model", tone: "error",
    });
    expect(limit.cause).toBeUndefined();
    expect(en(done({ ok: false, error: "every source failed" })).text).toBe("Could not look: no source answered");
    expect(en(done({ ok: false, error: "preferences.json is broken" })).text).toBe("Could not start looking");
  });

  test("a run the user stopped says how many were scored and how many are left, as a plain ending", () => {
    expect(en(done({ stopped: true, scored: 8, remaining: 32 }))).toEqual({ text: "Stopped. 8 jobs scored", detail: "32 still to score", tone: "plain", busy: false });
    expect(en(done({ stopped: true, scored: 1, remaining: 0 }))).toEqual({ text: "Stopped. 1 job scored", tone: "plain", busy: false });
  });

  test("a plain AI failure names its cause, and keeps the program's last line as the detail", () => {
    const said = (error: string) => stopWords("failed", error, words("en"));
    expect(said("claude: success: 401: Invalid API key · Please run /login")).toEqual({
      text: "Your AI is signed out", title: "Your AI is signed out", body: "Jobs are found but not scored. Sign in to your AI program again. In Claude Code, type /login.",
    });
    expect(said("opencode exited 1: Error: getaddrinfo ENOTFOUND api.example.com").text).toBe("Scoring stopped: the AI could not be reached");
    expect(said("claude: success: 529: Overloaded").text).toBe("Scoring stopped: the AI service is busy");
    expect(said("claude exited 1: something odd\nWarning: config ignored\nFatal: the thing broke")).toEqual({
      text: "Scoring stopped: the AI program reported an error", title: "Scoring stopped", body: "The AI program reported an error", detail: "Fatal: the thing broke",
    });
    expect(stopWords("failed", "claude: 401: Invalid API key", words("ar")).title).toBe("يلزم تسجيل الدخول");
    expect(stopWords("limit", "429", words("en"))).toEqual({
      text: "Scoring stopped: the AI reached its usage limit. Try again later, or choose another AI in Settings",
      title: "Scoring stopped", body: "The AI reached its usage limit. Try again later, or choose another AI in Settings",
    });
  });

  test("after a while the bar goes back to when it last looked", () => {
    expect(en(done({ at: ago(ENDED_SHOWN_MS + 1000), found: 3 })).text).toBe("Last looked 2 hours ago");
  });
});

test("Arabic counts take their own forms and Western digits", () => {
  const ar = (activity: Activity) => findView(status(activity), NOW, words("ar"));
  expect(ar(done({ found: 2, landed: landed(2) })).text).toBe("انتهى البحث. وظيفتان جديدتان لك");
  expect(ar(done({ found: 5, landed: landed(5) })).text).toBe("انتهى البحث. 5 وظائف جديدة لك");
  expect(ar(done({ found: 5, landed: landed(0, 0, 5) })).text).toBe("انتهى البحث. لا جديد لك");
  expect(ar({ phase: "reading", done: 12, of: 40, fetched: 10 }).text).toBe("جارٍ قراءة الإعلانات، 12 من 40");
});

test("an app that stopped answering says so, and nothing it was doing reads as going on", () => {
  const scoring: Activity = { phase: "scoring", done: 24, of: 53, scored: 24, stopping: false };
  expect(findView(status(scoring), NOW, words("en"), false)).toEqual({ text: "The app is closed. Start it again", tone: "error", busy: false });
  expect(findView(status(scoring), NOW, words("en"), true).busy).toBe(true);
});
