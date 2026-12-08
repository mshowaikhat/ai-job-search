// The toast "A newer version is ready": one look a day at most, a newer release told once each start of the app until it
// is installed, a current copy told nothing, and nothing at all when GitHub cannot be reached. No test here reaches the network:
// the lookup is a fake, and the real one is run on a fake `fetch`.
import { afterEach, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi, type ApiDeps } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { fetchLatest, LOOK_EVERY_MS, ownTag, RELEASES_URL, updateNotice, type Lookup, type Release } from "../server/update_notice.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const NEWER: Release = { tag: "saudi-v1.2.0", title: "AI Job Search, Saudi edition 1.2" };
const HAVE = "saudi-v1.1.2";
const T0 = new Date("2026-12-04T09:00:00Z");
const after = (ms: number) => new Date(T0.getTime() + ms);
// What one start of the app has told the person.
const start = () => ({ tag: null as string | null });

// A lookup that counts its looks and answers from `answer`, which a test changes between days.
function lookup(answer: { latest: Release | null | "throws"; current: string | null }) {
  const calls = { latest: 0, current: 0 };
  const made: Lookup = {
    latest: async () => {
      calls.latest++;
      if (answer.latest === "throws") throw new Error("getaddrinfo ENOTFOUND api.github.com");
      return answer.latest;
    },
    current: async () => {
      calls.current++;
      return answer.current;
    },
    distance: async () => null,
    localChanges: async () => false,
  };
  return { made, calls };
}

function stateFile() {
  const dir = mkdtempSync(join(tmpdir(), "ksa-notice-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "profile", "update_notice.json");
}

test("the app looks for a newer release once a day at most, whoever asks and however often", async () => {
  const path = stateFile();
  const { made, calls } = lookup({ latest: NEWER, current: HAVE });
  const told = start();
  await updateNotice(path, made, told, T0);
  await updateNotice(path, made, told, after(60_000));
  await updateNotice(path, made, told, after(LOOK_EVERY_MS - 1));
  expect(calls.latest).toBe(1);
  // A day on, it looks again, and once.
  await updateNotice(path, made, told, after(LOOK_EVERY_MS));
  await updateNotice(path, made, told, after(LOOK_EVERY_MS + 5_000));
  expect(calls.latest).toBe(2);
  // The time and the result are kept in a file of their own, so a restart of the app does not look again.
  const kept = JSON.parse(readFileSync(path, "utf8"));
  expect(kept).toEqual({ checkedAt: after(LOOK_EVERY_MS).toISOString(), latest: NEWER });
  const restarted = lookup({ latest: NEWER, current: HAVE });
  await updateNotice(path, restarted.made, start(), after(LOOK_EVERY_MS + 60_000));
  expect(restarted.calls.latest).toBe(0);
});

test("a newer release is told once in a start of the app, with its tag and title", async () => {
  const path = stateFile();
  const { made } = lookup({ latest: NEWER, current: HAVE });
  const told = start();
  expect(await updateNotice(path, made, told, T0)).toEqual({ tag: "saudi-v1.2.0", title: "AI Job Search, Saudi edition 1.2" });
  expect(await updateNotice(path, made, told, after(60_000))).toBeNull();
});

test("the same version is told again on every start of the app until it is installed, and a newer one in the same start", async () => {
  const path = stateFile();
  const answer = { latest: NEWER as Release | null, current: HAVE as string | null };
  const { made } = lookup(answer);
  const told = start();
  expect(await updateNotice(path, made, told, T0)).toEqual(NEWER);
  for (const days of [1, 2, 9]) expect(await updateNotice(path, made, told, after(days * LOOK_EVERY_MS))).toBeNull();
  // A restart tells it again, once.
  const again = start();
  expect(await updateNotice(path, made, again, after(10 * LOOK_EVERY_MS))).toEqual(NEWER);
  expect(await updateNotice(path, made, again, after(10 * LOOK_EVERY_MS + 1))).toBeNull();
  // The next version is told, once, without a restart.
  answer.latest = { tag: "saudi-v1.3.0", title: "AI Job Search, Saudi edition 1.3" };
  expect(await updateNotice(path, made, again, after(11 * LOOK_EVERY_MS))).toEqual(answer.latest);
  expect(await updateNotice(path, made, again, after(12 * LOOK_EVERY_MS))).toBeNull();
  // Once installed, a restart tells nothing.
  answer.current = "saudi-v1.3.0";
  expect(await updateNotice(path, made, start(), after(13 * LOOK_EVERY_MS))).toBeNull();
});

test("a current copy is told nothing: the same version, an older one, or a copy that cannot say which version it is", async () => {
  expect(await updateNotice(stateFile(), lookup({ latest: { tag: HAVE, title: "same" }, current: HAVE }).made, start(), T0)).toBeNull();
  expect(await updateNotice(stateFile(), lookup({ latest: { tag: "saudi-v1.1.0", title: "older" }, current: HAVE }).made, start(), T0)).toBeNull();
  // This edition renamed its tags (ksa-v, then saudi-v), and the numbers still compare.
  expect(await updateNotice(stateFile(), lookup({ latest: { tag: "saudi-v1.1.0", title: "x" }, current: "ksa-v1.0.0" }).made, start(), T0)).toEqual({ tag: "saudi-v1.1.0", title: "x" });
  expect(await updateNotice(stateFile(), lookup({ latest: NEWER, current: null }).made, start(), T0)).toBeNull();
  // A tag that is not this edition's is nothing to compare with.
  expect(await updateNotice(stateFile(), lookup({ latest: { tag: "v9.0.0", title: "the original" }, current: HAVE }).made, start(), T0)).toBeNull();
  // A current copy has told nobody anything: a release out later is told.
  const path = stateFile();
  const answer = { latest: { tag: HAVE, title: "same" } as Release | null, current: HAVE as string | null };
  const { made } = lookup(answer);
  const told = start();
  expect(await updateNotice(path, made, told, T0)).toBeNull();
  expect(told.tag).toBeNull();
  answer.latest = NEWER;
  expect(await updateNotice(path, made, told, after(LOOK_EVERY_MS))).toEqual(NEWER);
});

test("offline, or a lookup that throws, tells nothing, counts as the day's look, and logs nothing", async () => {
  const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) => spyOn(console, m).mockImplementation(() => {}));
  const path = stateFile();
  const { made, calls } = lookup({ latest: null, current: HAVE });
  expect(await updateNotice(path, made, start(), T0)).toBeNull();
  expect(await updateNotice(path, made, start(), after(60_000))).toBeNull();
  expect(calls.latest).toBe(1);
  const thrown = lookup({ latest: "throws", current: HAVE });
  expect(await updateNotice(stateFile(), thrown.made, start(), T0)).toBeNull();
  // A failed look keeps what an earlier one found, and the release it found is still told once when it is first asked.
  const answer = { latest: NEWER as Release | null, current: null as string | null };
  const later = lookup(answer);
  const kept = stateFile();
  const told = start();
  expect(await updateNotice(kept, later.made, told, T0)).toBeNull();
  answer.latest = null;
  answer.current = HAVE;
  expect(await updateNotice(kept, later.made, told, after(LOOK_EVERY_MS))).toEqual(NEWER);
  expect(await updateNotice(kept, later.made, told, after(2 * LOOK_EVERY_MS))).toBeNull();
  for (const spy of spies) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
});

test("the real lookup asks the public releases page for one thing and sends nothing about the person", async () => {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const get = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), init });
    return new Response(JSON.stringify({ tag_name: "saudi-v1.2.0", name: "  AI Job Search, Saudi edition 1.2  ", body: "notes", author: { login: "someone" } }), { status: 200 });
  }) as typeof fetch;
  expect(await fetchLatest(get)).toEqual(NEWER);
  expect(asked).toHaveLength(1);
  expect(asked[0]!.url).toBe(RELEASES_URL);
  expect(RELEASES_URL).toBe("https://api.github.com/repos/mshowaikhat/ai-job-search/releases/latest");
  const init = asked[0]!.init!;
  expect(init.method ?? "GET").toBe("GET");
  expect(init.body).toBeUndefined();
  // Only a content type and a fixed program name: no token, no cookie, no folder or name of this computer.
  expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual(["Accept", "User-Agent"]);
  expect((init.headers as Record<string, string>)["User-Agent"]).toBe("ai-job-search-update-check");
  expect(init.credentials).toBeUndefined();
});

test("the real lookup reads a refusal, a rate limit, a broken answer and a dead network as no release", async () => {
  const answering = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  const release = (extra: object) => JSON.stringify({ tag_name: "saudi-v1.2.0", name: "x", ...extra });
  expect(await fetchLatest(answering(404, '{"message":"Not Found"}'))).toBeNull();
  expect(await fetchLatest(answering(403, '{"message":"API rate limit exceeded"}'))).toBeNull();
  expect(await fetchLatest(answering(429, ""))).toBeNull();
  expect(await fetchLatest(answering(200, "<html>captive portal</html>"))).toBeNull();
  expect(await fetchLatest(answering(200, "[]"))).toBeNull();
  expect(await fetchLatest(answering(200, JSON.stringify({ tag_name: "v2.2.0" })))).toBeNull();
  expect(await fetchLatest(answering(200, release({ draft: true })))).toBeNull();
  expect(await fetchLatest(answering(200, release({ prerelease: true })))).toBeNull();
  expect(await fetchLatest((async () => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof fetch)).toBeNull();
  // No title falls back to the tag.
  expect(await fetchLatest(answering(200, JSON.stringify({ tag_name: "saudi-v1.2.0" })))).toEqual({ tag: "saudi-v1.2.0", title: "saudi-v1.2.0" });
});

test("a copy's own version is the highest tag of this edition it contains, not the original's tags", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-tags-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]] as const) git("config", key, value);
  writeFileSync(join(dir, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-qm", "one");
  for (const tag of ["v2.2.0", "ksa-v1.0.0", "saudi-v1.1.0", "saudi-v1.10.0", "saudi-v1.9.3", "saudi-vNext"]) git("tag", tag);
  return expect(ownTag(dir)).resolves.toBe("saudi-v1.10.0");
}, 30_000);

test("a folder that is not a git copy has no version of its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-nogit-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  expect(await ownTag(dir)).toBeNull();
});

// ---------------------------------------------------------------- the routes

function setup(deps: Partial<ApiDeps> = {}) {
  const { ws, cleanup } = fixtureWorkspace();
  const api = createApi(ws, { ...fakeDeps(), ...deps });
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const call = async <T>(path: string, method = "GET", body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as T) };
  };
  return { ws, call };
}

test("the notice route tells a newer release once each start and keeps knowing it, looks once, and keeps its answer under profile/", async () => {
  const { made, calls } = lookup({ latest: NEWER, current: HAVE });
  const { ws, call } = setup({ updates: made });
  expect(await call("/update/notice")).toEqual({ status: 200, body: { notice: NEWER, known: NEWER } });
  expect((await call("/update/notice")).body).toEqual({ notice: null, known: NEWER });
  expect((await call("/update/notice")).body).toEqual({ notice: null, known: NEWER });
  expect(calls.latest).toBe(1);
  expect(ws.updateNotice.replaceAll("\\", "/")).toMatch(/\/profile\/update_notice\.json$/);
  expect(JSON.parse(readFileSync(ws.updateNotice, "utf8"))).toMatchObject({ latest: NEWER });
  // The app started again tells it again, once.
  const restarted = setup({ updates: made });
  expect((await restarted.call("/update/notice")).body).toEqual({ notice: NEWER, known: NEWER });
  expect((await restarted.call("/update/notice")).body).toEqual({ notice: null, known: NEWER });
});

test("two asks at once share one look and only one is told", async () => {
  const { made, calls } = lookup({ latest: NEWER, current: HAVE });
  const { call } = setup({ updates: made });
  const answers = await Promise.all([call<{ notice: unknown }>("/update/notice"), call<{ notice: unknown }>("/update/notice")]);
  expect(answers.map((a) => a.body!.notice)).toEqual([NEWER, null]);
  expect(calls.latest).toBe(1);
});

test("the notice route says nothing for a copy with nothing newer, and for a lookup that fails", async () => {
  const nothing = { notice: null, known: null };
  expect((await setup({ updates: lookup({ latest: { tag: HAVE, title: "same" }, current: HAVE }).made }).call("/update/notice")).body).toEqual(nothing);
  expect((await setup({ updates: lookup({ latest: "throws", current: HAVE }).made }).call("/update/notice")).body).toEqual(nothing);
  // The fakes every other test runs on look at nothing.
  expect((await setup().call("/update/notice")).body).toEqual(nothing);
});

test("there is no route to hide the notice: the toast is told once each start and that is all", async () => {
  expect((await setup().call("/update/notice/hide", "POST", { tag: NEWER.tag })).status).toBe(404);
});
