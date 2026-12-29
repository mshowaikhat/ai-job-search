// Work another program runs on the same jobs file (the scheduled check, an agent's command) shows on the page as it goes,
// and stops showing when that program ends or dies.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createApi, type LiveEvent, type Status } from "../server/api.ts";
import { open } from "../server/db/index.ts";
import { workElsewhere } from "../server/elsewhere.ts";
import { watchWorkspace } from "../server/watch.ts";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { counted, message } from "../src/lib/i18n.tsx";
import { findView, offersReadAgain, type Words } from "../src/shell/findStatus.ts";

const cleanups: (() => void | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const words = (lang: "en" | "ar"): Words => ({ lang, t: (key, vars) => message(lang, key, vars), count: (key, n, vars) => counted(lang, key, n, vars) });

function served() {
  const { ws, cleanup } = fixtureWorkspace({ jobs: 2, ranHoursAgo: 2 });
  const api = createApi(ws, fakeDeps(() => []));
  cleanups.push(cleanup, () => api.close());
  const status = async () => (await (await api.routes.request("/status")).json()) as Status;
  const line = async (lang: "en" | "ar" = "en") => {
    const view = findView(await status(), new Date(), words(lang));
    return { said: [view.text, view.detail].filter(Boolean).join(", "), busy: view.busy };
  };
  return { ws, api, status, line };
}

async function program(db: string) {
  const child = Bun.spawn(["bun", join(import.meta.dir, "other_program.ts"), db], { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true });
  const answers = child.stdout.getReader();
  const step = async (line: string) => {
    child.stdin.write(`${line}\n`);
    child.stdin.flush();
    await answers.read();
  };
  const die = async () => {
    child.kill();
    await child.exited;
  };
  cleanups.push(die);
  return { step, die };
}

test("each step of another program's check is said while it runs, and it is over once the program is", async () => {
  const s = served();
  expect((await s.line()).said).toBe("Last looked 2 hours ago");
  const p = await program(s.ws.db);
  await p.step("read linkedin-search");
  await p.step("read company:Example Co");
  await p.step("read company:Sample Health");
  await p.step("read-done company:Example Co");
  expect(await s.line()).toEqual({ said: "Looking on LinkedIn, 1 company read so far", busy: true });
  expect((await s.line("ar")).said).toBe("جارٍ البحث في LinkedIn، قُرئت شركة واحدة حتى الآن".replace("،", ","));
  await p.step("read-done company:Sample Health");
  await p.step("read-done linkedin-search");
  await p.step("ask titles");
  expect((await s.line()).said).toBe("Checking job titles");
  await p.step("ask-done titles");
  await p.step("text");
  expect((await s.line()).said).toBe("Reading postings");
  await p.step("ask score");
  expect((await s.line()).said).toBe("Scoring");
  await p.step("ask-done score");
  await p.step("ask score");
  expect((await s.line()).said).toBe("Scoring, 5 scored so far");
  // The scores are in; the companies' own pages are quiet work.
  await p.step("ask-done score");
  await p.step("ask careers");
  expect((await s.line()).busy).toBe(false);
});

test("a program that dies in the middle stops showing by itself, with nothing asked", async () => {
  const s = served();
  const p = await program(s.ws.db);
  await p.step("read company:Example Co");
  expect(await s.line()).toEqual({ said: "Looking at 1 company", busy: true });
  const events: LiveEvent[] = [];
  const reader = (await s.api.routes.request("/events")).body!.getReader();
  cleanups.push(() => reader.cancel());
  const heard = (async () => {
    for (;;) {
      const { value } = await reader.read();
      for (const e of new TextDecoder().decode(value).split("\n\n")) if (e.startsWith("data: ")) events.push(JSON.parse(e.slice(6)) as LiveEvent);
      const over = events.find((e) => e.type === "elsewhere");
      if (over) return over;
    }
  })();
  await p.die();
  expect(await heard).toEqual({ type: "elsewhere", elsewhere: null });
  expect((await s.line()).busy).toBe(false);
}, 15_000);

test("the page hears of another program's writes at once, while that program still has the file open", async () => {
  const s = served();
  const p = await program(s.ws.db);
  await s.line();
  let changed = 0;
  let resume = () => {};
  const stop = watchWorkspace(s.ws, (what) => {
    if (what.includes("jobs")) (changed++, resume());
  });
  cleanups.push(stop);
  await Bun.sleep(500);
  for (const step of ["read linkedin-search", "read company:Example Co", "read-done company:Example Co"]) {
    const before = changed;
    const heard = new Promise<void>((done) => (resume = done));
    await p.step(step);
    await Promise.race([heard, Bun.sleep(2000)]);
    expect(changed).toBeGreaterThan(before);
    await Bun.sleep(400);
  }
  // Reading the file is no change to it: a page that reads again on each change would never stop.
  const before = changed;
  await s.line();
  await Bun.sleep(600);
  expect(changed).toBe(before);
}, 15_000);

describe("what is not work going on", () => {
  const withRun = (pid: number | null, startedAgoMs: number) => {
    const { ws, cleanup } = fixtureWorkspace({ jobs: 1 });
    const store = open(ws.db, ws.repo);
    cleanups.push(cleanup, () => store.db.close());
    store.db.query("INSERT INTO source_runs (source, started_at, pid) VALUES ('linkedin-search', ?, ?)").run(new Date(Date.now() - startedAgoMs).toISOString(), pid);
    return store;
  };

  test("a run left open by a version that did not say which program made it, or by this app itself", () => {
    expect(workElsewhere(withRun(null, 1000), { running: () => true })).toBeNull();
    expect(workElsewhere(withRun(process.pid, 1000), { running: () => true })).toBeNull();
  });

  test("a run so old that another program must have its process number now", () => {
    expect(workElsewhere(withRun(1, 60_000), { running: () => true })).toMatchObject({ phase: "checking" });
    expect(workElsewhere(withRun(1, 4 * 3_600_000), { running: () => true })).toBeNull();
  });
});

test("the app's own work is what the line says, and Read LinkedIn again waits for another program's", () => {
  const status = {
    activity: { phase: "reading", done: 3, of: 9, fetched: 3 }, elsewhere: { phase: "scoring", scored: 0 }, lastRun: null, failures: [],
    refresh: { startedAt: new Date().toISOString(), finished: {}, leftOut: 4 },
  } as unknown as Status;
  expect(findView(status, new Date(), words("en")).text).toBe("Reading postings, 3 of 9");
  const idle = { ...status, activity: { phase: "idle" } } as Status;
  expect(offersReadAgain(idle, new Date())).toBe(false);
  expect(offersReadAgain({ ...idle, elsewhere: null }, new Date())).toBe(true);
});
