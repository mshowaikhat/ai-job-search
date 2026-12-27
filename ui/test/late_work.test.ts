// What a check does after its sources: every step says what it is, and the companies' own pages, which no job or score
// waits for, are looked at once the check has said it is done.
import { afterEach, expect, test } from "bun:test";
import type { Activity, ApiDeps, LiveEvent, Status } from "../server/api.ts";
import { createApi } from "../server/api.ts";
import { getCareersPage, open } from "../server/db/index.ts";
import type { Web } from "../server/discover/careers_check.ts";
import type { Source } from "../server/refresh.ts";
import { tallyOf } from "../server/scoring/score.ts";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";

const CHOICE = { runtime: "claude", model: "haiku", effort: null } as const;
const TEXT = "A data analyst role building SQL models and dashboards for the retail team. ".repeat(8);
const COMPANIES = ["Example Co", "Sample Health", "Sample Bank"].map((name, i) => ({ name, careers_url: `https://jobs${i}.example.com/careers` }));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const until = async (what: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300; i++) {
    if (await what()) return;
    await Bun.sleep(10);
  }
  throw new Error("it never came");
};

// A server whose careers pages open only when `open()` is called, and that keeps every activity it tells.
function served(over: Partial<ApiDeps> = {}, sources: Source[] = [{ name: "company:Example Co", run: async () => ({ kind: "ok", postings: [fixtureJob(1), fixtureJob(2)] }) }]) {
  const { ws, cleanup } = fixtureWorkspace({ followed: COMPANIES, scoring: CHOICE, prefs: { roles: ["Nurse"] } });
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const asked: string[] = [];
  const web: Web = {
    search: async () => ({ kind: "results", urls: [] }),
    page: async (url) => {
      asked.push(new URL(url).host);
      await gate;
      return { url, final: url, host: new URL(url).host, status: "http 500" };
    },
    reader: async () => null,
    vendorTotal: async () => null,
    render: async (url) => ({ url, final: url, status: "http 500", links: [], buttons: [], network: [] }),
    json: async () => null,
  };
  const api = createApi(ws, {
    ...fakeDeps(() => sources),
    careers: { web: () => web, runner: () => async () => Promise.reject(new Error("no model in tests")), installed: () => true },
    judgeTitles: async ({ titles }) => ({ verdicts: titles.map(() => "keep" as const), usage: null }),
    texts: () => async () => ({ kind: "ok", text: TEXT, via: "page" }),
    score: async (_store, _choice, { onJob }) => {
      onJob?.("one", "scored");
      return { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: 1 }) } };
    },
    ...over,
  });
  cleanups.push(cleanup, () => api.close(), () => release());
  const told: Activity[] = [];
  const reader = { current: null as ReadableStreamDefaultReader<Uint8Array> | null };
  const listen = async () => {
    const res = await api.routes.request("/events");
    reader.current = res.body!.getReader();
    void (async () => {
      for (let text = ""; ; ) {
        const { value, done } = await reader.current!.read();
        if (done) return;
        text += new TextDecoder().decode(value);
        const events = text.split("\n\n");
        text = events.pop()!;
        for (const e of events) {
          if (!e.startsWith("data: ")) continue;
          const event = JSON.parse(e.slice(6)) as LiveEvent;
          if (event.type === "activity") told.push(event.activity);
        }
      }
    })().catch(() => {});
    cleanups.push(() => void reader.current!.cancel().catch(() => {}));
  };
  const status = async () => (await (await api.routes.request("/status")).json()) as Status;
  const press = () => api.routes.request("/refresh", { method: "POST" });
  const ended = () => until(async () => (await status()).activity.phase === "done");
  const judged = () => {
    const store = open(ws.db, ws.repo);
    try {
      return COMPANIES.filter((c) => getCareersPage(store, c.name) !== null).length;
    } finally {
      store.db.close();
    }
  };
  return { api, asked, told, listen, status, press, ended, judged, release: () => release() };
}

test("a check says it is done with its jobs scored while the careers pages are still to be read, and ends once", async () => {
  const s = served();
  await s.listen();
  await s.press();
  await s.ended();
  expect((await s.status()).activity).toMatchObject({ phase: "done", ok: true, found: 2, scored: 1 });
  await until(() => s.asked.length > 0);
  expect((await s.status()).activity.phase).toBe("done");
  s.release();
  await s.api.settled();
  expect(new Set(s.asked).size).toBe(COMPANIES.length);
  expect(s.told.filter((a) => a.phase === "done")).toHaveLength(1);
});

test("a press during the late work starts a check that ends by itself, and the pages left are read after it", async () => {
  const s = served();
  await s.press();
  await s.ended();
  await until(() => s.asked.length > 0);
  const first = (await s.status()).refresh!.id;
  await s.press();
  await until(async () => {
    const now = await s.status();
    return now.refresh!.id === first + 1 && now.activity.phase === "done";
  });
  // The page under way still holds the late work: no second one began beside it.
  expect(new Set(s.asked).size).toBe(1);
  s.release();
  await s.api.settled();
  await s.api.settled();
  expect(new Set(s.asked).size).toBe(COMPANIES.length);
});

test("one company's own look reads its page alone", async () => {
  const s = served();
  s.release();
  await s.api.routes.request("/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ company: "Example Co" }) });
  await s.ended();
  await s.api.settled();
  expect(new Set(s.asked)).toEqual(new Set(["jobs0.example.com"]));
});

test("the titles put to the AI are a step of their own with a count, and the steps never show the check before's numbers", async () => {
  let n = 0;
  const source: Source = { name: "company:Example Co", run: async () => (n++, { kind: "ok", postings: [fixtureJob(n * 10), fixtureJob(n * 10 + 1)] }) };
  const s = served({}, [source]);
  s.release();
  await s.listen();
  for (let check = 1; check <= 2; check++) {
    s.told.length = 0;
    await s.press();
    await until(() => s.told.at(-1)?.phase === "done");
    const steps = s.told.map((a) => a.phase).filter((p, i, all) => p !== all[i - 1]);
    expect(steps).toEqual(["checking", "titles", "reading", "scoring", "done"]);
    const titles = s.told.filter((a) => a.phase === "titles");
    expect(titles[0]).toMatchObject({ done: 0 });
    expect(titles.at(-1)!.done).toBe(titles.at(-1)!.of);
    expect(s.told.find((a) => a.phase === "reading")).toMatchObject({ done: 0 });
    expect(s.told.find((a) => a.phase === "scoring")).toMatchObject({ done: 0, scored: 0 });
  }
});
