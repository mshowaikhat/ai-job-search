// Every LinkedIn request of the computer waits in one queue (linkedin.ts linkedinQueue): leaving 3 to 9 s apart, one at a
// time, across the plans of one process and across processes; each start and each refusal counted. A company's careers
// read leaves its lane and its minute while its LinkedIn part waits (refresh.ts).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkRecord, linkedinCounts, open, sourceRuns, takeLinkedInTurn, type Store } from "../server/db/index.ts";
import { SLOW_ERROR } from "../server/discover/failure.ts";
import { liveFetcher } from "../server/enrich.ts";
import type { Runner } from "../server/fetch/ladder.ts";
import { GAP_MS, linkedinQueue, runLinkedInSearch, type Request } from "../server/linkedin.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshAll, refreshSource, type Source } from "../server/refresh.ts";
import { runSearch } from "../server/sources.ts";

const PREFS = (parsePreferences({ linkedin: { enabled: true } }) as { ok: true; prefs: Preferences }).prefs;
const ROLE: Request = { kind: "role", what: "a page" };
const never = () => false;
const quiet = () => {};

const dir = mkdtempSync(join(tmpdir(), "ksa-linkedin-pace-"));
const opened: Store[] = [];
afterAll(() => {
  for (const s of opened) s.db.close();
  rmSync(dir, { recursive: true, force: true });
});
const openAt = (path: string): Store => {
  const store = open(path);
  opened.push(store);
  return store;
};
let files = 0;
const fileStore = (): Store => openAt(join(dir, `jobs-${files++}.db`));
// The start a queue's log line gives, in ms.
const startOf = (line: string) => Date.parse(line.split(" ")[0]!);

test("the gap between two starts is drawn anew each time, between 3 and 9 s", async () => {
  let now = 1_000_000;
  const waited: number[] = [];
  const draws = [0, 1, 0.5];
  const pace = linkedinQueue(open(":memory:"), {
    random: () => draws.shift() ?? 0, clock: () => now, sleep: async (ms) => (waited.push(ms), void (now += ms)), log: quiet,
  });
  const send = async () => {};
  await pace(ROLE, send, never); // the first goes at once, and draws 3 s for the next
  await pace(ROLE, send, never); // waits 3 s, draws 9 s
  now += 2_000; // 2 s pass doing something else
  await pace(ROLE, send, never); // waits the 7 s left
  await pace(ROLE, send, never); // the 6 s drawn last
  expect(waited).toEqual([3_000, 7_000, 6_000]);
  expect(GAP_MS).toEqual({ min: 3_000, max: 9_000 });
});

test("left to chance, every gap is in range and they differ", async () => {
  let now = 0;
  const starts: number[] = [];
  const pace = linkedinQueue(open(":memory:"), { clock: () => now, sleep: async (ms) => void (now += ms), log: quiet });
  for (let i = 0; i < 60; i++) await pace(ROLE, async () => starts.push(now), never);
  const gaps = starts.slice(1).map((t, i) => t - starts[i]!);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(3_000);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(9_000);
  expect(new Set(gaps).size).toBeGreaterThan(30);
});

// Runs `n` requests through `pace` side by side, noting the most in flight.
async function burst(pace: ReturnType<typeof linkedinQueue>, n: number, flight: { now: number; most: number }) {
  await Promise.all(Array.from({ length: n }, () => pace(ROLE, async () => {
    flight.most = Math.max(flight.most, ++flight.now);
    await Bun.sleep(10);
    flight.now--;
  }, never)));
}
const gapsOf = (starts: number[]) => {
  const sorted = starts.toSorted((a, b) => a - b);
  return sorted.slice(1).map((t, i) => t - sorted[i]!);
};

test("two plans in one process, each with its own store on the same file, share one queue", async () => {
  const path = join(dir, "shared.db");
  const gap = { min: 60, max: 60 };
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const [a, b] = [linkedinQueue(openAt(path), { gap, log }), linkedinQueue(openAt(path), { gap, log })];
  const flight = { now: 0, most: 0 };
  await Promise.all([burst(a, 3, flight), burst(b, 3, flight)]);
  expect(lines).toHaveLength(6);
  expect(flight.most).toBe(1);
  for (const g of gapsOf(lines.map(startOf))) expect(g).toBeGreaterThanOrEqual(60);
});

test("a second process on the same file waits its turn in the same queue, and every start is counted once", async () => {
  const path = join(dir, "two-processes.db");
  open(path).db.close();
  const child = join(dir, "child.ts");
  const server = resolve(import.meta.dir, "..", "server").replaceAll("\\", "/");
  writeFileSync(child, `import { open } from "${server}/db/index.ts";
import { linkedinQueue } from "${server}/linkedin.ts";
const pace = linkedinQueue(open(process.argv[2]), { gap: { min: 150, max: 150 } });
for (let i = 0; i < 3; i++) await pace({ kind: "detail", what: "x" }, async () => {}, () => false);
`);
  const proc = Bun.spawn([process.execPath, child, path], { stdout: "pipe", stderr: "pipe", windowsHide: true });
  const mine: string[] = [];
  const pace = linkedinQueue(openAt(path), { gap: { min: 150, max: 150 }, log: (l) => mine.push(l) });
  // This process starts its own requests once the other has sent its first.
  const watch = openAt(path);
  while (!linkedinCounts(watch).some((c) => c.kind === "detail")) await Bun.sleep(10);
  for (let i = 0; i < 3; i++) await pace(ROLE, async () => {}, never);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(err).toBe("");
  expect(code).toBe(0);
  const theirs = out.trim().split("\n");
  expect(theirs).toHaveLength(3);
  // This process asked while the other was still sending, and no two starts of either came closer than the gap.
  for (const g of gapsOf([...mine, ...theirs].map(startOf))) expect(g).toBeGreaterThanOrEqual(150);
  const store = openAt(path);
  expect(linkedinCounts(store).map(({ kind, sent }) => [kind, sent])).toEqual([["detail", 3], ["role", 3]]);
}, 30_000);

test("each start is written to the log", async () => {
  const lines: string[] = [];
  const pace = linkedinQueue(open(":memory:"), { clock: () => 0, log: (l) => lines.push(l) });
  await pace({ kind: "company", what: `"Acme" in Riyadh, page 1` }, async () => {}, never);
  expect(lines).toEqual([`1970-01-01T00:00:00.000Z linkedin: company "Acme" in Riyadh, page 1`]);
});

// ---- the gap holds between the moments requests leave, not their turns ----

// A request leaves some time after its turn (the CLI is a process to start, slower some times than others). Each
// `delays` entry is that time for one request, which then takes `rest` ms more to end. Returns when each left.
async function leaving(delays: number[], { says, rest = 400 }: { says: boolean; rest?: number }): Promise<number[]> {
  let now = 0;
  const left: number[] = [];
  const pace = linkedinQueue(open(":memory:"), { gap: { min: 3_000, max: 3_000 }, clock: () => now, sleep: async (ms) => void (now += ms), log: quiet });
  for (const delay of delays) {
    await pace(ROLE, async (sent) => {
      now += delay;
      left.push(now);
      if (says) sent(now);
      now += rest;
    }, never);
  }
  return left;
}

test("the gap holds between the moments requests leave, however long each took to get going", async () => {
  const left = await leaving([600, 50, 900, 10], { says: true });
  for (const g of gapsOf(left)) expect(g).toBeGreaterThanOrEqual(3_000);
  // It waits no more than the delay it does not know: 3 s from when the last one left, plus this one's own start.
  expect(gapsOf(left)).toEqual([3_050, 3_900, 3_010]);
});

test("a request that does not say when it left is taken to have left at its end", async () => {
  const left = await leaving([600, 50, 900, 10], { says: false });
  for (const g of gapsOf(left)) expect(g).toBeGreaterThanOrEqual(3_000);
});

test("a second process waits for the moment the other's request left, even while that request is still starting", async () => {
  const path = join(dir, "late-start.db");
  open(path).db.close();
  const child = join(dir, "late-child.ts");
  const server = resolve(import.meta.dir, "..", "server").replaceAll("\\", "/");
  // The other process's request leaves 600 ms after its turn and ends 100 ms later; it prints when it left.
  writeFileSync(child, `import { open } from "${server}/db/index.ts";
import { linkedinQueue } from "${server}/linkedin.ts";
const pace = linkedinQueue(open(process.argv[2]), { gap: { min: 200, max: 200 }, log: () => {} });
await pace({ kind: "detail", what: "x" }, async (sent) => {
  await Bun.sleep(600);
  const at = Date.now();
  sent(at);
  console.log(at);
  await Bun.sleep(100);
}, () => false);
`);
  const proc = Bun.spawn([process.execPath, child, path], { stdout: "pipe", stderr: "pipe", windowsHide: true });
  const watch = openAt(path);
  // This process asks once the other has taken its turn, before its request has left.
  while (!linkedinCounts(watch).some((c) => c.kind === "detail")) await Bun.sleep(5);
  let mine = 0;
  await linkedinQueue(openAt(path), { gap: { min: 200, max: 200 }, log: quiet })(ROLE, async () => void (mine = Date.now()), never);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(err).toBe("");
  expect(code).toBe(0);
  expect(mine - Number(out.trim())).toBeGreaterThanOrEqual(200);
}, 30_000);

test("a request a dead process left marked as under way is taken to have left 30 s after its turn", async () => {
  let now = 0;
  const store = open(":memory:");
  takeLinkedInTurn(store, now, 3_000, null); // its process died before the request ended
  let mine = -1;
  await linkedinQueue(store, { clock: () => now, sleep: async (ms) => void (now += ms), log: quiet })(ROLE, async () => void (mine = now), never);
  expect(mine).toBe(33_000);
});

test("a search hears when its CLI says it sent the request, the last time it says so", async () => {
  const cli = join(dir, "says-sent.ts");
  writeFileSync(cli, `console.error(JSON.stringify({ sent: 1000 }));
console.error(JSON.stringify({ sent: 2000 }));
console.log(JSON.stringify({ meta: {}, results: [] }));`);
  const heard: number[] = [];
  const result = await runSearch("linkedin-search", cli, [], dir, 30, (at) => heard.push(at));
  expect(result.kind).toBe("ok");
  expect(heard).toEqual([2000]);
});

// ---- refusals: counted, never retried ----

const NO_PAGES = {
  maxRung: "plain" as const,
  runner: { exec: () => Promise.reject(new Error("no exec")), http: () => Promise.reject(new Error("the page ladder was used")), daemonPid: () => null } satisfies Runner,
};
const job = { id: "linkedin:4101", source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/4101", portalId: "4101", title: "Data Analyst" };

test("a posting's text answered with LinkedIn's sign-in page is a refusal, counted as one", async () => {
  const store = fileStore();
  const asked: string[][] = [];
  const signIn = JSON.stringify({ id: "4101", title: "(untitled)", company: null, location: null, description: null, isActive: true });
  const fetch = liveFetcher("/repo", NO_PAGES, async (_skill, args) => (asked.push(args), { code: 0, stdout: signIn, stderr: "" }));
  const outcome = await fetch(job, linkedinQueue(store, { log: quiet }));
  expect(outcome.kind).toBe("blocked");
  expect(asked).toEqual([["detail", job.url, "--no-retry", "--print-sent", "--format", "json"]]);
  expect(linkedinCounts(store)).toMatchObject([{ kind: "detail", sent: 1, refused: 1 }]);
});

test("a posting's text LinkedIn answered with a 429 is blocked and counted refused; a real one is not", async () => {
  const store = fileStore();
  const pace = linkedinQueue(store, { gap: { min: 0, max: 0 }, log: quiet });
  const limited = liveFetcher("/repo", NO_PAGES, async () => ({ code: 1, stdout: "", stderr: JSON.stringify({ error: "Request failed: 429 Too Many Requests", code: "DETAIL_FAILED" }) }));
  expect((await limited(job, pace)).kind).toBe("blocked");
  const text = "Analyse the data the company runs on and report on it every week. ".repeat(20);
  const real = liveFetcher("/repo", NO_PAGES, async () => ({ code: 0, stdout: JSON.stringify({ title: "Data Analyst", company: "Tabby", description: text }), stderr: "" }));
  expect((await real(job, pace)).kind).toBe("ok");
  expect(linkedinCounts(store)).toMatchObject([{ kind: "detail", sent: 2, refused: 1 }]);
});

test("a search page LinkedIn refused ends the search: one request, counted refused, the CLI told not to retry", async () => {
  const root = join(dir, "refusing");
  const calls = join(root, "calls.log");
  const cliDir = join(root, ".agents", "skills", "linkedin-search", "cli", "src");
  mkdirSync(cliDir, { recursive: true });
  writeFileSync(join(cliDir, "cli.ts"), `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stderr.write(JSON.stringify({ error: "Request failed: 429 Too Many Requests", code: "SEARCH_FAILED" }) + "\\n");
process.exit(1);`);
  const store = fileStore();
  const count = await runLinkedInSearch(join(cliDir, "cli.ts"), root, 30, { days: 7 }, { location: "Riyadh, Saudi Arabia", keywords: "Data Analyst", company: null }, [], {
    pace: linkedinQueue(store, { log: quiet }),
  });
  expect(count.error).toContain("429");
  const made = readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
  expect(made).toHaveLength(1);
  expect(made[0]).toContain("--no-retry");
  expect(made[0]).toContain("--print-sent");
  expect(linkedinCounts(store)).toMatchObject([{ kind: "role", sent: 1, refused: 1 }]);
});

// ---- a company waiting for LinkedIn holds neither its lane nor its minute ----

const company = (name: string, linkedinMs: number, started: Record<string, number>, t0: number): Source => ({
  name: `company:${name}`,
  lane: { kind: "light", host: "jobs.example.com" },
  capMs: 100,
  async run() {
    started[name] = Date.now() - t0;
    await Bun.sleep(10);
    return { kind: "ok", postings: [{ source: `company:${name}`, url: `https://jobs.example.com/${name}/1`, title: "Data Analyst", company: name }] };
  },
  async linkedin() {
    await Bun.sleep(linkedinMs);
    return { kind: "ok", postings: [{ source: "linkedin-search", url: `https://sa.linkedin.com/jobs/view/${name.length}0${name.charCodeAt(0)}`, title: "Data Analyst", company: name }] };
  },
});

test("a company whose LinkedIn turn comes after its minute is not too long, and its LinkedIn jobs join its run", async () => {
  const store = open(":memory:");
  const started: Record<string, number> = {};
  const report = await refreshSource(store, company("Acme", 300, started, Date.now()), PREFS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 1, new: 2, how: { linkedin: { careers: null, found: 1, error: null } } });
  expect(sourceRuns(store, "company:Acme")).toMatchObject([{ outcome: "ok", new: 2 }]);
  // The run's time, which the next check's plan weighs (rotation.ts), is the careers read's, not LinkedIn's wait.
  expect(checkRecord(store, "company:Acme").lastMs).toBeLessThan(250);
});

test("a careers read past its minute still stores the LinkedIn jobs that came after, and says the page took too long", async () => {
  const store = open(":memory:");
  const slow: Source = { ...company("Slow", 50, {}, 0), async run() { await Bun.sleep(300); return { kind: "ok", postings: [] }; } };
  const report = await refreshSource(store, slow, PREFS);
  expect(report.outcome).toBe("ok");
  expect(report.outcome === "ok" && report.how?.linkedin?.careers).toStartWith(SLOW_ERROR);
  expect(report.outcome === "ok" && report.new).toBe(1);
});

test("a company leaves its lane when its careers read ends, so the next on its host starts while LinkedIn is still to come", async () => {
  const store = open(":memory:");
  const started: Record<string, number> = {};
  const t0 = Date.now();
  // Two at once from one host (refresh.ts PER_HOST): the third waits for one of the first two to leave.
  const reports = await refreshAll(store, [company("A", 400, started, t0), company("B", 400, started, t0), company("C", 400, started, t0)], PREFS, { log: quiet });
  expect(started.C).toBeLessThan(200);
  expect(reports.map((r) => r.outcome)).toEqual(["ok", "ok", "ok"]);
  expect(reports.every((r) => r.outcome === "ok" && r.how?.linkedin?.found === 1)).toBe(true);
});
