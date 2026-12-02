// The Settings routes over a made-up user: what they read, what they write into preferences.json, and the update run
// streamed to open pages. Every model list and schedule here is a fake, and so is the update, but for the tests that
// run it for real between git folders made on the spot.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeDeps, fixtureWorkspace, FIXTURE_MODELS } from "../scripts/fixture_workspace.ts";
import { createApi, type ApiDeps, type LiveEvent, type ModelList, type SettingsView, type UpdateRun } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { loadPreferences } from "../server/prefs.ts";
import { updateApp } from "../server/settings.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function setup(options: Parameters<typeof fixtureWorkspace>[0] = {}, deps: Partial<ApiDeps> = {}) {
  const { ws, cleanup } = fixtureWorkspace(options);
  const api = createApi(ws, { ...fakeDeps(), ...deps });
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const call = async <T>(path: string, method = "GET", body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  };
  return { ws, app, call, raw: () => JSON.parse(readFileSync(ws.prefs, "utf8")) };
}

test("settings read the scoring choice, schedule, browser and filters, with nothing chosen for a new user", async () => {
  const { call } = setup();
  const { status, body } = await call<SettingsView>("/settings");
  expect(status).toBe(200);
  expect(body.scoring).toBeNull();
  expect(body.schedule).toEqual({ cadence: "weekdays", time: "18:00", notify: true } as SettingsView["schedule"]);
  expect(body.browser).toBe("headless");
  expect(body.filters).toEqual({ salaryMin: null, places: [], remote: true, workModes: [], employmentTypes: [], excludeTitleTerms: [], roles: [], experience: [], graduatePrograms: null, tamheer: null });
  expect(body.installed).toEqual({ claude: true, opencode: true });
});

test("a change is merged into preferences.json, keeping what Settings does not show", async () => {
  const { ws, call, raw } = setup();
  writeFileSync(ws.prefs, JSON.stringify({ beginner: true, linkedin: { enabled: true }, salaryMin: { amount: 120000, currency: "SAR", period: "year" } }));
  expect((await call<SettingsView>("/settings")).body.filters.salaryMin).toBe(10000);
  const change = {
    scoring: { runtime: "opencode", model: "opencode/beam-free", effort: null },
    browser: "visible",
    filters: { salaryMin: 15000, places: ["Riyadh", " Jeddah ", "Riyadh"], employmentTypes: ["full_time"], excludeTitleTerms: ["intern"] },
  };
  const { status, body } = await call<SettingsView>("/settings", "PUT", change);
  expect(status).toBe(200);
  expect(body.scoring).toEqual(change.scoring as SettingsView["scoring"]);
  expect(body.filters).toEqual({ salaryMin: 15000, places: ["Riyadh", "Jeddah"], remote: true, workModes: [], employmentTypes: ["full_time"], excludeTitleTerms: ["intern"], roles: [], experience: [], graduatePrograms: null, tamheer: null });
  const file = raw();
  expect(file.beginner).toBe(true);
  expect(file.linkedin).toEqual({ enabled: true });
  expect(file.salaryMin).toEqual({ amount: 15000, currency: "SAR", period: "month" });
  expect(file.browser).toEqual({ maxRung: "visible" });
  expect(loadPreferences(ws.prefs).ok).toBe(true);
  // The same change twice leaves the same file.
  const before = readFileSync(ws.prefs, "utf8");
  await call("/settings", "PUT", change);
  expect(readFileSync(ws.prefs, "utf8")).toBe(before);
  // No minimum takes the minimum out.
  await call("/settings", "PUT", { filters: { salaryMin: null } });
  expect(raw().salaryMin).toBeUndefined();
});

test("a change that is not a setting, or would not parse, is refused and nothing is written", async () => {
  const { ws, call } = setup();
  const before = readFileSync(ws.prefs, "utf8");
  for (const bad of [{}, { nationality: "x" }, { browser: "kiosk" }, { scoring: { runtime: "gpt", model: "x" } }, { filters: { salaryMin: -5 } }, { filters: { employmentTypes: ["gig"] } }, { schedule: { cadence: "hourly", time: "18:00", notify: true } }]) {
    expect((await call("/settings", "PUT", bad)).status).toBe(400);
  }
  expect(readFileSync(ws.prefs, "utf8")).toBe(before);
});

test("a schedule change saves at once, Task Scheduler follows in the background, and the last choice wins", async () => {
  const moved: unknown[] = [];
  let release = () => {};
  const { call, raw } = setup({}, {
    // Task Scheduler is slow: the first change is still being applied when the next two arrive.
    reschedule: (_ws, s) => new Promise<void>((resolve) => {
      moved.push(s);
      release = resolve;
    }),
  });
  const daily = { cadence: "daily", time: "07:30", notify: false, enabled: true };
  const weekly = { cadence: "weekly", time: "09:00", notify: true, enabled: true };
  const off = { ...weekly, enabled: false };
  for (const schedule of [daily, weekly, off]) expect((await call("/settings", "PUT", { schedule })).status).toBe(200);
  // Every save is in the file before Task Scheduler has answered once; off is a saved choice like any other.
  expect(raw().schedule).toEqual(off);
  expect(moved).toEqual([daily]);
  expect((await call<{ schedule: { saving: boolean } }>("/status")).body.schedule.saving).toBe(true);
  release();
  await Bun.sleep(10);
  // The two changes made while the first applied are applied once, as the file has them now.
  expect(moved).toEqual([daily, off]);
  release();
  await Bun.sleep(10);
  expect((await call<{ schedule: { saving: boolean } }>("/status")).body.schedule.saving).toBe(false);
  await call("/settings", "PUT", { browser: "visible" });
  expect(moved).toHaveLength(2);
});

test("a schedule change made while the task is read back after the last one is still applied", async () => {
  const moved: unknown[] = [];
  const reads: (() => void)[] = [];
  const { call } = setup({}, {
    reschedule: async (_ws, s) => void moved.push(s),
    // Reading the task back is slow; the user changes the time again meanwhile.
    taskState: () => new Promise((resolve) => reads.push(() => resolve({ installed: true, nextRun: null, otherCopies: [] }))),
  });
  const first = { cadence: "daily", time: "20:30", notify: true, enabled: true };
  const second = { ...first, time: "18:00" };
  await call("/settings", "PUT", { schedule: first });
  await Bun.sleep(10);
  expect(moved).toEqual([first]);
  await call("/settings", "PUT", { schedule: second });
  for (const read of reads.splice(0)) read();
  await Bun.sleep(10);
  expect(moved).toEqual([first, second]);
  for (const read of reads.splice(0)) read();
  await Bun.sleep(10);
  expect((await call<{ schedule: { saving: boolean } }>("/status")).body.schedule.saving).toBe(false);
});

test("the language chosen in Settings is saved where setup keeps it, for the launcher and the scheduled check", async () => {
  const { ws, call } = setup();
  const marker = join(dirname(ws.prefs), "setup.json");
  const before = JSON.parse(readFileSync(marker, "utf8"));
  expect((await call<{ saved: boolean }>("/language", "PUT", { lang: "ar" })).body).toEqual({ saved: true });
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ ...before, language: "ar" });
  expect((await call("/language", "PUT", { lang: "fr" })).status).toBe(400);
  expect((await call("/language", "PUT")).status).toBe(400);

  // Before setup has finished there is no marker to hold it, and none is made.
  const fresh = setup({ setup: "needed" });
  expect((await fresh.call<{ saved: boolean }>("/language", "PUT", { lang: "ar" })).body).toEqual({ saved: false });
  expect(existsSync(join(dirname(fresh.ws.prefs), "setup.json"))).toBe(false);
});

test("status never waits on Task Scheduler", async () => {
  const { call } = setup({}, { taskState: () => new Promise(() => {}) });
  const started = Date.now();
  const status = await call<{ nextRun: string | null; schedule: { installed: boolean | null } }>("/status");
  expect(Date.now() - started).toBeLessThan(1000);
  expect(status.body).toMatchObject({ nextRun: null, schedule: { installed: null } });
});

test("models are listed live from the runtime's CLI, free ones marked, and a missing runtime says so", async () => {
  const { call } = setup({}, { models: async (r) => (r === "opencode" ? null : FIXTURE_MODELS.claude) });
  const claude = await call<ModelList>("/models/claude");
  expect(claude.body).toEqual({ installed: true, models: FIXTURE_MODELS.claude });
  expect(claude.body.models.every((m) => !m.free)).toBe(true);
  expect((await call<ModelList>("/models/opencode")).body).toEqual({ installed: false, models: [] });
  expect((await call("/models/gpt")).status).toBe(400);
  expect(FIXTURE_MODELS.opencode.filter((m) => m.free).map((m) => m.id)).toEqual(["opencode/beam-free", "opencode/big-pickle"]);
});

async function updateEvents(app: ReturnType<typeof createApp>, act: () => unknown): Promise<UpdateRun[]> {
  const controller = new AbortController();
  const res = await app.request("/api/events", { signal: controller.signal });
  const reader = res.body!.getReader();
  const runs: UpdateRun[] = [];
  const deadline = setTimeout(() => controller.abort(), 3000);
  void act();
  let text = "";
  try {
    while (!runs.at(-1)?.finished) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
      const parts = text.split("\n\n");
      text = parts.pop()!;
      for (const p of parts) {
        const data = p.split("\n").find((l) => l.startsWith("data:"));
        if (!data) continue;
        const e = JSON.parse(data.slice(5)) as LiveEvent;
        if (e.type === "update") runs.push(e.run);
      }
    }
  } catch {}
  clearTimeout(deadline);
  controller.abort();
  return runs;
}

test("Update streams each line to open pages, then says whether anything changed", async () => {
  const { app, call } = setup({}, {
    update: async (onLine) => {
      onLine("Updating 1111111..2222222");
      onLine("Fast-forward");
      return { ok: true, changed: true };
    },
  });
  const runs = await updateEvents(app, () => call<UpdateRun>("/update", "POST"));
  expect(runs.map((r) => r.lines.length)).toEqual([0, 1, 2, 2]);
  expect(runs.at(-1)!.finished).toMatchObject({ ok: true, changed: true });
  expect((await call<UpdateRun>("/update")).body.lines).toEqual(["Updating 1111111..2222222", "Fast-forward"]);
});

test("an update that fails keeps the words it failed with and is not ok", async () => {
  const { app, call } = setup({}, { update: async (onLine) => (onLine("fatal: unable to access the remote"), { ok: false, changed: false }) });
  const runs = await updateEvents(app, () => call("/update", "POST"));
  expect(runs.at(-1)!.finished).toMatchObject({ ok: false, changed: false });
  expect(runs.at(-1)!.lines).toEqual(["fatal: unable to access the remote"]);
});

// A folder as install.ps1 and /setup leave it: a clone that follows its remote, its profile files filled in and
// marked for git to leave alone. `publish` puts a new version on the remote.
function installedApp() {
  const dir = mkdtempSync(join(tmpdir(), "ksa-update-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const scripts = join(import.meta.dir, "..", "scripts");
  const paths = (JSON.parse(readFileSync(join(scripts, "profile_paths.json"), "utf8")) as { paths: string[] }).paths;
  const [source, remote, app] = ["source", "remote.git", "app"].map((name) => join(dir, name)) as [string, string, string];
  const put = (root: string, path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const p of paths) put(source, p, "# Template\n\nYour name: [YOUR_NAME]\n\nHow to use it.\n");
  mkdirSync(join(source, "ui", "scripts"), { recursive: true });
  for (const f of ["privacy.py", "profile_paths.json"]) copyFileSync(join(scripts, f), join(source, "ui", "scripts", f));
  git(dir, "init", "-q", "--bare", "-b", "main", "remote.git");
  git(dir, "init", "-q", "-b", "main", "source");
  for (const [key, value] of [["user.email", "t@example.com"], ["user.name", "t"], ["core.autocrlf", "false"]] as const) git(source, "config", key, value);
  const publish = (message: string) => {
    git(source, "add", ".");
    git(source, "commit", "-qm", message);
    git(source, "push", "-q", remote, "main");
  };
  publish("template");
  git(dir, "clone", "-q", "-c", "core.autocrlf=false", remote, "app");
  const protect = spawnSync(process.platform === "win32" ? "python" : "python3", ["ui/scripts/privacy.py", "protect"], { cwd: app, encoding: "utf8", windowsHide: true });
  if (protect.status !== 0) throw new Error(`privacy.py protect: ${protect.stderr}`);
  put(app, "CLAUDE.md", "# Template\n\nYour name: A Made-up Person\n\nHow to use it.\n");
  return { source, app, put, publish, git };
}

test("Update takes a new version that changes a profile file /setup filled in, and keeps what the person wrote", async () => {
  const { source, app, put, publish, git } = installedApp();
  put(source, "CLAUDE.md", "# Template\n\nYour name: [YOUR_NAME]\n\nHow to use it, said better.\n");
  put(source, "ui/new_screen.txt", "new\n");
  publish("a new version");

  const lines: string[] = [];
  expect(await updateApp((l) => lines.push(l), app)).toEqual({ ok: true, changed: true });
  expect(existsSync(join(app, "ui", "new_screen.txt"))).toBe(true);
  expect(readFileSync(join(app, "CLAUDE.md"), "utf8")).toBe("# Template\n\nYour name: A Made-up Person\n\nHow to use it, said better.\n");
  // Still marked for git to leave alone, so the person's text can never be committed.
  expect(git(app, "ls-files", "-v", "--", "CLAUDE.md")).toStartWith("S ");

  expect(await updateApp((l) => lines.push(l), app)).toEqual({ ok: true, changed: false });
  expect(lines.at(-1)).toContain("Already up to date");
}, 60_000);

test("an update whose template change lands on the person's own lines is taken, and says which files to look at", async () => {
  const { source, app, put, publish } = installedApp();
  put(source, "CLAUDE.md", "# Template\n\nYour full name: [YOUR_NAME]\n\nHow to use it.\n");
  publish("the name line changed");

  const lines: string[] = [];
  expect(await updateApp((l) => lines.push(l), app)).toEqual({ ok: false, changed: true });
  expect(lines.at(-1)).toContain("CLAUDE.md");
  expect(readFileSync(join(app, "CLAUDE.md"), "utf8")).toContain("A Made-up Person");
}, 60_000);

test("a folder that follows no branch says so and changes nothing", async () => {
  const { app, git } = installedApp();
  git(app, "branch", "--unset-upstream");
  const lines: string[] = [];
  expect(await updateApp((l) => lines.push(l), app)).toEqual({ ok: false, changed: false });
  expect(lines).toEqual(["This folder does not follow a branch to update from."]);
}, 60_000);
