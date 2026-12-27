// Whether the AI program that scores is signed in, asked beside a check's sources, and what the page then says at once.
import { afterEach, expect, test } from "bun:test";
import { createApi, type Status } from "../server/api.ts";
import { open, startScoreRun, finishScoreRun } from "../server/db/index.ts";
import { causeOf } from "../server/scoring/cause.ts";
import { parseClaudeBatch } from "../server/scoring/runtimes.ts";
import { claudeStatus, signIn, type SignIn } from "../server/scoring/signin.ts";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

test("a sign-in that ended or was refused is the program being signed out, not a refused request", () => {
  for (const said of [
    "claude: 400: invalid_grant", "claude exited 1: Refresh token expired", "OAuth refresh failed (HTTP 400)",
    'claude: 400: {"error":"invalid_grant","error_description":"Refresh token expired"}', "Not logged in · Please run /login",
  ]) expect([said, causeOf(said)]).toEqual([said, "signed_out"]);
  expect(causeOf("claude: 400: prompt is too long")).toBe("refused");
  expect(causeOf("claude: 400: invalid_request_error")).toBe("refused");
});

test("a sign-in that ended says nothing about the jobs sent, so none counts as tried", () => {
  const refused = (result: string) => () => parseClaudeBatch([{ type: "result", subtype: "success", is_error: true, api_error_status: 400, result }]);
  expect(refused("invalid_grant: Refresh token expired")).toThrow(expect.objectContaining({ problem: "failed", aboutJobs: false }));
  expect(refused("prompt is too long")).toThrow(expect.objectContaining({ problem: "failed", aboutJobs: true }));
});

test("claude's own status is read as signed in, signed out or not known, and a sign-in past its end is out", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const said = (status: object) => claudeStatus(JSON.stringify(status, null, 2), now);
  expect(said({ loggedIn: true })).toBe("in");
  expect(said({ loggedIn: true, loginExpiresAt: null })).toBe("in");
  expect(said({ loggedIn: true, loginExpiresAt: "2026-06-02T00:00:00Z" })).toBe("in");
  expect(said({ loggedIn: true, loginExpiresAt: "2026-06-01T00:00:00Z" })).toBe("out");
  expect(said({ loggedIn: false, authMethod: "none" })).toBe("out");
  expect(said({ version: 3 })).toBe("unknown");
  expect(claudeStatus("error: unknown command 'auth'", now)).toBe("unknown");
  expect(claudeStatus("", now)).toBe("unknown");
});

test("opencode cannot say whether a sign-in still works, so it is never asked", async () => {
  expect(await signIn("opencode", async () => Promise.reject(new Error("asked")))).toBe("unknown");
});

test("a status command that fails or never ends is not known, within its time", async () => {
  expect(await signIn("claude", async () => Promise.reject(new Error("no such program")))).toBe("unknown");
  const started = performance.now();
  expect(await signIn("claude", () => new Promise(() => {}), 50)).toBe("unknown");
  expect(performance.now() - started).toBeLessThan(2000);
});

// A check whose one source waits until `finish` is called.
function checking(answer: SignIn | Promise<SignIn>, { auto = true, failedBefore = false } = {}) {
  const { ws, cleanup } = fixtureWorkspace({ jobs: 2, scoring: { runtime: "claude", model: "haiku", effort: null, auto } });
  if (failedBefore) {
    const store = open(ws.db, ws.repo);
    const run = startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 2 });
    finishScoreRun(store, run, { outcome: "error", error: "failed: Not logged in", durationMs: 1, usage: null });
    store.db.close();
  }
  let finish = () => {};
  const held = new Promise<void>((done) => (finish = done));
  let read = false;
  let asked = 0;
  const api = createApi(ws, {
    ...fakeDeps(() => [{
      name: "ats-search",
      run: async () => {
        read = true;
        await held;
        return { kind: "ok" as const, postings: [], warnings: [] };
      },
    }]),
    signIn: async () => (asked++, answer),
  });
  cleanups.push(cleanup, () => api.close());
  const status = async () => (await (await api.routes.request("/status")).json()) as Status;
  const until = async (ok: (s: Status) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const s = await status();
      if (ok(s)) return s;
      await Bun.sleep(10);
    }
    throw new Error("the status never came");
  };
  return {
    status, until, finish, wasRead: () => read, asked: () => asked,
    start: () => api.routes.request("/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
  };
}

test("signed out is said while the sources are still being read, and the search goes on", async () => {
  const c = checking("out");
  await c.start();
  const s = await c.until((s) => s.failures.length > 0);
  expect(s.activity.phase).toBe("checking");
  expect(s.failures).toMatchObject([{ kind: "scoring", problem: "failed", at: s.refresh!.startedAt }]);
  expect(causeOf(s.failures[0]!.error)).toBe("signed_out");
  expect(c.wasRead()).toBe(true);
  c.finish();
  expect((await c.until((s) => s.activity.phase === "done")).refresh!.finished!.ok).toBe(true);
});

test("an answer that never comes holds nothing up and says nothing", async () => {
  const c = checking(new Promise(() => {}));
  await c.start();
  c.finish();
  const s = await c.until((s) => s.refresh?.finished != null);
  expect(s.refresh!.finished!.ok).toBe(true);
});

test("signed in since the last failure: the check does not repeat the old notice; not known leaves it", async () => {
  const back = checking("in", { failedBefore: true });
  await back.start();
  await back.until((s) => s.activity.phase === "checking" && s.failures.length === 0);
  back.finish();
  const unsure = checking("unknown", { failedBefore: true });
  await unsure.start();
  await Bun.sleep(50);
  expect((await unsure.status()).failures).toHaveLength(1);
  unsure.finish();
});

test("with scoring after a check off, nothing is asked", async () => {
  const c = checking("out", { auto: false });
  await c.start();
  c.finish();
  const s = await c.until((s) => s.activity.phase === "done");
  expect([c.asked(), s.failures]).toEqual([0, []]);
});
