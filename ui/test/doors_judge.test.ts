// The doors the rules leave open are put to the person's AI once, at follow or relink time (server/discover/judge.ts),
// with only the candidates; checks reuse the stored verdicts; with no AI chosen, or when it stops, the candidates are
// dropped. The AI is a fake: nothing here starts a model.
import { afterAll, describe, expect, test } from "bun:test";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { getCompanySource, open, setCompanySource } from "../server/db/index.ts";
import { followedSource } from "../server/discover/company.ts";
import type { Discovery } from "../server/discover/discover.ts";
import type { Door, Undecided } from "../server/discover/doors.ts";
import { DOORS_SCHEMA, judgeOnce, liveJudge, type DoorJudge } from "../server/discover/judge.ts";
import { refreshSource } from "../server/refresh.ts";
import type { ScoringChoice } from "../server/scoring/runtimes.ts";
import { Stop, type BatchCall } from "../server/scoring/score.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { runTask } from "./task_helper.ts";

const CHOICE: ScoringChoice = { runtime: "claude", model: "sonnet", effort: null };
const SITE = "https://careers.acme.sa/";
const LIST: Door = { program: "jobs", how: "list", url: SITE, label: "Careers" };
const HELLO: Undecided = { program: "jobs", how: "mailbox", url: "mailto:hello@acme.sa", label: "hello@acme.sa", context: "For vacancies, write to hello@acme.sa" };
const JOIN: Undecided = { program: "jobs", how: "form", url: "https://careers.acme.sa/join/talentcommunity/form", label: "Join Today", context: "Join Today | /join/talentcommunity/form | Acme Careers" };
const found: Discovery = { method: { kind: "list", url: SITE, vendor: null }, trail: [{ url: SITE, depth: 0, result: "ok", jobLinks: 3 }], doors: [LIST], undecided: [HELLO, JOIN] };

// A judge that says yes to the talent community form only, and counts its calls.
function countingJudge(): DoorJudge & { calls: { company: string; candidates: readonly Undecided[] }[] } {
  const calls: { company: string; candidates: readonly Undecided[] }[] = [];
  return Object.assign(async (input: { company: string; candidates: readonly Undecided[] }) => {
    calls.push(input);
    return Object.fromEntries(input.candidates.map((c) => [c.url, c.url === JOIN.url]));
  }, { calls });
}

describe("the call to the AI", () => {
  test("one tool-free call with the candidates numbered, their words only, and the answer's schema", async () => {
    const sent: BatchCall[] = [];
    const judge = liveJudge(() => async (call) => {
      sent.push(call);
      return { answer: JSON.stringify({ doors: [{ id: 1, door: false }, { id: 2, door: true }] }), usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } };
    }, () => true);
    expect(await judge({ company: "Acme", candidates: [HELLO, JOIN] }, CHOICE)).toEqual({ [HELLO.url]: false, [JOIN.url]: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.schema).toEqual(DOORS_SCHEMA);
    expect(sent[0]!.model).toBe("sonnet");
    expect(JSON.parse(sent[0]!.input)).toEqual({
      company: "Acme",
      candidates: [
        { id: 1, kind: "address", url: HELLO.url, label: HELLO.label, context: HELLO.context },
        { id: 2, kind: "link", url: JOIN.url, label: JOIN.label, context: JOIN.context },
      ],
    });
  });

  test("a candidate the answer leaves out is no door, and an answer that is not the JSON asked for stops", async () => {
    const answering = (answer: unknown) => liveJudge(() => async () => ({ answer, usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } }), () => true);
    expect(await answering({ doors: [{ id: 2, door: true }, { id: 9, door: true }] })({ company: "Acme", candidates: [HELLO, JOIN] }, CHOICE)).toEqual({ [HELLO.url]: false, [JOIN.url]: true });
    await expect(answering("I think the second one")({ company: "Acme", candidates: [HELLO] }, CHOICE)).rejects.toBeInstanceOf(Stop);
    await expect(answering({ verdicts: [] })({ company: "Acme", candidates: [HELLO] }, CHOICE)).rejects.toBeInstanceOf(Stop);
  });
});

describe("once, at follow time", () => {
  test("the AI's yes makes a door, its no and its silence do not", async () => {
    const judge = countingJudge();
    const judged = await judgeOnce("Acme", found, CHOICE, judge);
    expect(judged.doors).toEqual([LIST, { program: "jobs", how: "form", url: JOIN.url, label: "Join Today" }]);
    expect(judged.verdicts).toEqual({ [HELLO.url]: false, [JOIN.url]: true });
    expect(judge.calls).toEqual([{ company: "Acme", candidates: [HELLO, JOIN] }]);
  });

  test("with no AI chosen, nothing open, or an AI that stops, the open candidates are dropped and the rest stands", async () => {
    const judge = countingJudge();
    expect(await judgeOnce("Acme", found, null, judge)).toEqual({ doors: [LIST], verdicts: {} });
    expect(await judgeOnce("Acme", { doors: [LIST] }, CHOICE, judge)).toEqual({ doors: [LIST], verdicts: {} });
    expect(judge.calls).toEqual([]);
    const stopped = await judgeOnce("Acme", found, CHOICE, async () => Promise.reject(new Stop("limit", "claude: usage limit reached")));
    expect(stopped).toEqual({ doors: [LIST], verdicts: {}, problem: "limit" });
  });

  const { ws, cleanup } = fixtureWorkspace({ followed: [], scoring: CHOICE });
  const judge = countingJudge();
  const api = createApi(ws, { ...fakeDeps(), discover: async () => found, judgeDoors: judge });
  const app = createApp({ api: api.routes });
  afterAll(() => {
    api.close();
    cleanup();
  });

  test("following a company asks once and stores the verdicts with its source; a check reads them and asks nothing", async () => {
    const res = await runTask(app, { kind: "follow", query: SITE });
    expect(res.status).toBe(200);
    expect(judge.calls).toHaveLength(1);
    const store = open(ws.db, ws.repo);
    const name = (res.body as { name: string }).name;
    const stored = getCompanySource(store, name)!;
    expect(stored.doorVerdicts).toEqual({ [HELLO.url]: false, [JOIN.url]: true });
    expect(stored.doors?.map((d) => [d.how, d.url])).toEqual([["list", SITE], ["form", JOIN.url]]);

    // A check that finds the site again (its link changed under it) reads the stored verdicts. A new open candidate,
    // which the AI was never asked about, is no door.
    const NEW: Undecided = { ...HELLO, url: "mailto:people@acme.sa", label: "people@acme.sa" };
    setCompanySource(store, name, { startUrl: "https://old.acme.sa/", method: { kind: "none" }, trail: [] });
    const deps = {
      discover: async () => ({ ...found, undecided: [HELLO, JOIN, NEW] }),
      readReader: async () => ({ kind: "error" as const, message: "no reader" }),
      readList: async () => ({ outcome: { kind: "error" as const, rung: "plain" as const, message: "down" }, anchors: [], found: null, how: { start: "plain" as const, remembered: false, steps: [] } }),
    };
    const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
    await refreshSource(store, followedSource(store, { name, careersUrl: SITE, robotsOverride: null }, deps), NO_FILTERS);
    expect(judge.calls).toHaveLength(1);
    expect(getCompanySource(store, name)!.doors?.map((d) => d.url)).toEqual([SITE, JOIN.url]);
    store.db.close();
  });

  test("relinking a company asks again, about what is found at the new link", async () => {
    const store = open(ws.db, ws.repo);
    const name = store.db.query<{ name: string }, []>("SELECT name FROM companies LIMIT 1").get()!.name;
    store.db.close();
    const res = await app.request(`/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "relink", name, careersUrl: "https://careers.acme.sa/en/" }) });
    expect(res.status).toBe(202);
    for (let i = 0; i < 500 && judge.calls.length < 2; i++) await Bun.sleep(2);
    expect(judge.calls).toHaveLength(2);
  });
});
