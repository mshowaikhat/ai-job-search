// Every LinkedIn request of the computer waits in one queue (linkedin.ts linkedinQueue): leaving 2 s apart, one at a
// time, across the plans of one process and across processes; each start and each refusal counted, the 429s its CLI's
// own retries cleared included. LinkedIn stops for the rest of a check only after searches in a row fail with their
// retries used up. A company's careers read leaves its lane and its minute while its LinkedIn part waits (refresh.ts).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkRecord, linkedinCounts, open, sourceRuns, takeLinkedInTurn, type Store } from "../server/db/index.ts";
import { SLOW_ERROR } from "../server/discover/failure.ts";
import { liveFetcher } from "../server/enrich.ts";
import type { Runner } from "../server/fetch/ladder.ts";
import type { Company } from "../server/companies.ts";
import { linkedinQueue, linkedinSource, NETWORK_TRIES, readCompanyOnLinkedIn, searchKey, type Request, type Streak } from "../server/linkedin.ts";
import { parsePreferences, type LinkedInSettings, type Preferences } from "../server/prefs.ts";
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
  const gap = 60;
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
const pace = linkedinQueue(open(process.argv[2]), { gap: 150 });
for (let i = 0; i < 3; i++) await pace({ kind: "detail", what: "x" }, async () => {}, () => false);
`);
  // The count's day is the local date, and `bun test` runs this process in UTC while a child would take the machine's zone.
  // Left so, the two rows fall on different days for some hours of the night. The app's processes share one clock.
  const env = { ...process.env, TZ: Intl.DateTimeFormat().resolvedOptions().timeZone };
  const proc = Bun.spawn([process.execPath, child, path], { env, stdout: "pipe", stderr: "pipe", windowsHide: true });
  const mine: string[] = [];
  const pace = linkedinQueue(openAt(path), { gap: 150, log: (l) => mine.push(l) });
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
// `delays` entry is that time for one request, which then takes `rest` ms more to end. Returns when each left. The queue
// keeps the app's own gap, on a clock that moves only when it is told to.
async function leaving(delays: number[], { says, rest = 400 }: { says: boolean; rest?: number }): Promise<number[]> {
  let now = 0;
  const left: number[] = [];
  const pace = linkedinQueue(open(":memory:"), { clock: () => now, sleep: async (ms) => void (now += ms), log: quiet });
  for (const delay of delays) {
    await pace(ROLE, async (sent) => {
      now += delay;
      left.push(now);
      if (says) sent(now, null);
      now += rest;
    }, never);
  }
  return left;
}

test("back to back, requests leave 2 s apart, not 3 s or more", async () => {
  expect(gapsOf(await leaving([0, 0, 0, 0], { says: true, rest: 0 }))).toEqual([2_000, 2_000, 2_000]);
});

test("the 2 s hold between the moments requests leave, however long each took to get going", async () => {
  // It waits no more than the delay it does not know: 2 s from when the last one left, plus this one's own start.
  expect(gapsOf(await leaving([600, 50, 900, 10], { says: true }))).toEqual([2_050, 2_900, 2_010]);
});

test("a request that does not say when it left is taken to have left at its end", async () => {
  const left = await leaving([600, 50, 900, 10], { says: false });
  for (const g of gapsOf(left)) expect(g).toBeGreaterThanOrEqual(2_000);
});

test("a second process waits for the moment the other's request left, even while that request is still starting", async () => {
  const path = join(dir, "late-start.db");
  open(path).db.close();
  const child = join(dir, "late-child.ts");
  const server = resolve(import.meta.dir, "..", "server").replaceAll("\\", "/");
  // The other process's request leaves 600 ms after its turn and ends 100 ms later; it prints when it left.
  writeFileSync(child, `import { open } from "${server}/db/index.ts";
import { linkedinQueue } from "${server}/linkedin.ts";
const pace = linkedinQueue(open(process.argv[2]), { gap: 200, log: () => {} });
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
  await linkedinQueue(openAt(path), { gap: 200, log: quiet })(ROLE, async () => void (mine = Date.now()), never);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(err).toBe("");
  expect(code).toBe(0);
  expect(mine - Number(out.trim())).toBeGreaterThanOrEqual(200);
}, 30_000);

test("a request a dead process left marked as under way is taken to have left 120 s after its turn", async () => {
  let now = 0;
  const store = open(":memory:");
  takeLinkedInTurn(store, now, 2_000, null); // its process died before the request ended
  let mine = -1;
  await linkedinQueue(store, { clock: () => now, sleep: async (ms) => void (now += ms), log: quiet })(ROLE, async () => void (mine = now), never);
  // The app lets a CLI run 120 s, its retries and their waits included, so a request still marked then has died.
  expect(mine).toBe(122_000);
});

test("a search hears each time its CLI says it sent the request, once for each try", async () => {
  const cli = join(dir, "says-sent.ts");
  writeFileSync(cli, `console.error(JSON.stringify({ sent: 1000 }));
console.error(JSON.stringify({ sent: 2000 }));
console.log(JSON.stringify({ meta: {}, results: [] }));`);
  const heard: number[] = [];
  const result = await runSearch("linkedin-search", cli, [], dir, 30, (at) => heard.push(at));
  expect(result.kind).toBe("ok");
  expect(heard).toEqual([1000, 2000]);
});

// ---- refusals: retried by the CLI, and every 429 counted ----

const NO_PAGES = {
  maxRung: "plain" as const,
  runner: { exec: () => Promise.reject(new Error("no exec")), http: () => Promise.reject(new Error("the page ladder was used")), daemonPid: () => null } satisfies Runner,
};
const job = { id: "linkedin:4101", source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/4101", portalId: "4101", title: "Data Analyst" };

test("a posting's text answered with LinkedIn's sign-in page is a refusal, counted as one", async () => {
  const store = fileStore();
  const asked: string[][] = [];
  const signIn = JSON.stringify({ id: "4101", title: "(untitled)", company: null, location: null, description: null, isActive: true });
  const fetch = liveFetcher("/repo", NO_PAGES, { linkedin: true, run: async (_skill, args) => (asked.push(args), { code: 0, stdout: signIn, stderr: "" }) });
  const outcome = await fetch(job, linkedinQueue(store, { log: quiet }));
  expect(outcome.kind).toBe("blocked");
  expect(asked).toEqual([["detail", job.url, "--print-sent", "--format", "json"]]);
  expect(linkedinCounts(store)).toMatchObject([{ kind: "detail", sent: 1, refused: 1 }]);
});

test("a posting's text LinkedIn still answered with a 429 after every retry is blocked and counted refused; a real one is not", async () => {
  const store = fileStore();
  const pace = linkedinQueue(store, { gap: 0, log: quiet });
  const limited = liveFetcher("/repo", NO_PAGES, { linkedin: true, run: async () => ({ code: 1, stdout: "", stderr: JSON.stringify({ error: "Request failed: 429 Too Many Requests", code: "DETAIL_FAILED" }) }) });
  expect((await limited(job, pace)).kind).toBe("blocked");
  const text = "Analyse the data the company runs on and report on it every week. ".repeat(20);
  const real = liveFetcher("/repo", NO_PAGES, { linkedin: true, run: async () => ({ code: 0, stdout: JSON.stringify({ title: "Data Analyst", company: "Tabby", description: text }), stderr: "" }) });
  expect((await real(job, pace)).kind).toBe("ok");
  expect(linkedinCounts(store)).toMatchObject([{ kind: "detail", sent: 2, refused: 1 }]);
});

// A linkedin-search stand-in that answers by its keywords and logs each call's arguments. "Refused ..." is a search
// LinkedIn turned away on every try, the first and the CLI's six retries; "Flaky ..." one whose first two tries got a 429
// that the CLI's retries cleared; "Busy ..." one whose first two tries met LinkedIn's server failing (a 503); any other
// gets one card. Told to (--print-sent), it says when each try left and, on a retry, what the try before it answered, as
// the real CLI does.
function fakeCli(name: string): { cli: string; root: string; asked: () => string[][] } {
  const root = join(dir, name);
  const calls = join(root, "calls.log");
  const cli = join(root, "cli.ts");
  mkdirSync(root, { recursive: true });
  writeFileSync(cli, `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
const q = args[args.indexOf("-q") + 1] ?? "";
const tries = q.startsWith("Refused") ? 7 : q.startsWith("Flaky") || q.startsWith("Busy") ? 3 : 1;
const status = q.startsWith("Busy") ? 503 : 429;
if (args.includes("--print-sent")) for (let i = 0; i < tries; i++) console.error(JSON.stringify(i ? { sent: Date.now(), after: status } : { sent: Date.now() }));
if (q.startsWith("Refused")) {
  console.error(JSON.stringify({ error: "Request failed: 429 Too Many Requests", code: "SEARCH_FAILED" }));
  process.exit(1);
}
// "Offline ..." never reaches LinkedIn; "Blip ..." does not on its first call, as a home connection that drops a moment.
const calledBefore = readFileSync(${JSON.stringify(calls)}, "utf8").split("\\n").filter((l) => l && JSON.parse(l).includes(q)).length > 1;
if (q.startsWith("Offline") || (q.startsWith("Blip") && !calledBefore)) {
  console.error(JSON.stringify({ error: "getaddrinfo ENOTFOUND www.linkedin.com", code: "SEARCH_FAILED" }));
  process.exit(1);
}
const id = [...q].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1e9, 7);
console.log(JSON.stringify({ meta: { count: 1, page: 1 }, results: [{ id: String(id), title: q, company: "Acme", url: "https://sa.linkedin.com/jobs/view/" + id }] }));
`);
  return { cli, root, asked: () => readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) };
}

const ON: LinkedInSettings = { ...PREFS.linkedin, locations: ["Riyadh, Saudi Arabia"] };
const key = (keywords: string) => searchKey({ location: "Riyadh, Saudi Arabia", keywords, company: null });

// Runs one check's role searches through LinkedIn's queue on a clock that moves only when the queue waits, so its gaps
// take no time. Returns what the check found, the keywords of each search sent, in order, and what the queue counted.
async function searchRoles(name: string, roles: string[], streak?: Streak) {
  const { cli, root, asked } = fakeCli(name);
  const store = fileStore();
  let now = 0;
  const pace = linkedinQueue(store, { clock: () => now, sleep: async (ms) => void (now += ms), log: quiet });
  const result = await linkedinSource(cli, root, 30, { settings: ON, roles, followed: [], pace, streak }).run({ days: 7 });
  if (result.kind !== "ok") throw new Error(`the check's LinkedIn failed: ${result.message}`);
  const args = asked();
  return { result, args, sent: args.map((a) => a[a.indexOf("-q") + 1]), counts: linkedinCounts(store) };
}

test("a search whose 429s the CLI's own retries cleared returns its jobs, the run goes on, and each 429 is counted", async () => {
  const { result, args, sent, counts } = await searchRoles("flaky", ["Flaky Analyst", "Data Analyst"]);
  expect(sent).toEqual(["Flaky Analyst", "Data Analyst"]);
  expect(result.postings.map((p) => p.title)).toEqual(["Flaky Analyst", "Data Analyst"]);
  expect(result.searched).toEqual([key("Flaky Analyst"), key("Data Analyst")]);
  expect(result.warnings).toEqual([]);
  // The CLI retries on its own; the app only asks it to say when each try left.
  for (const a of args) {
    expect(a).not.toContain("--no-retry");
    expect(a).toContain("--print-sent");
  }
  // Three tries for the first search (two 429s, then its answer) and one for the second.
  expect(counts).toMatchObject([{ kind: "role", sent: 4, refused: 2 }]);
});

test("a retry after LinkedIn's server failed (a 5xx) is counted apart, not as a refusal", async () => {
  const { result, counts } = await searchRoles("busy", ["Busy Analyst", "Flaky Analyst"]);
  expect(result.postings.map((p) => p.title)).toEqual(["Busy Analyst", "Flaky Analyst"]);
  expect(counts).toMatchObject([{ kind: "role", sent: 6, refused: 2, serverFailed: 2 }]);
});

test("two searches in a row that fail after every retry do not stop LinkedIn; the third does, and the rest are not sent, with why", async () => {
  const { result, sent, counts } = await searchRoles("stop", ["Data Analyst", "Refused A", "Refused B", "Refused C", "Data Engineer", "Data Scientist"]);
  expect(sent).toEqual(["Data Analyst", "Refused A", "Refused B", "Refused C"]);
  expect(result.postings.map((p) => p.title)).toEqual(["Data Analyst"]);
  expect(result.searched).toEqual([key("Data Analyst")]);
  expect(result.warnings).toHaveLength(5);
  for (const w of result.warnings!.slice(0, 3)) expect(w).toContain("429");
  for (const w of result.warnings!.slice(3)) expect(w).toMatch(/not sent.*3 searches in a row failed/);
  // Each failed search's seven tries left and were refused.
  expect(counts).toMatchObject([{ kind: "role", sent: 1 + 3 * 7, refused: 3 * 7 }]);
});

test("a search that succeeds between failures starts the count again", async () => {
  const roles = ["Refused A", "Refused B", "Data Analyst", "Refused C", "Refused D", "Data Engineer", "Refused E", "Refused F", "Refused G", "Data Scientist"];
  const { result, sent } = await searchRoles("reset", roles);
  expect(sent).toEqual(roles.slice(0, -1));
  expect(result.postings.map((p) => p.title)).toEqual(["Data Analyst", "Data Engineer"]);
  expect(result.warnings!.at(-1)).toMatch(/^"Data Scientist" in Riyadh, Saudi Arabia: not sent/);
});

test("a search whose page did not reach LinkedIn once (ENOTFOUND) is asked again in its turn and returns its cards, and does not count toward the stop", async () => {
  const streak: Streak = { failed: 2 };
  const { result, sent, counts } = await searchRoles("blip", ["Blip Analyst"], streak);
  expect(sent).toEqual(["Blip Analyst", "Blip Analyst"]);
  expect(result.postings.map((p) => p.title)).toEqual(["Blip Analyst"]);
  expect(result.searched).toEqual([key("Blip Analyst")]);
  expect(result.warnings).toEqual([]);
  expect(streak.failed).toBe(0);
  // Each try waited its turn in the queue and was counted as sent; a network failure is not LinkedIn refusing.
  expect(counts).toMatchObject([{ kind: "role", sent: 2, refused: 0 }]);
});

test("searches that never reach LinkedIn, each after its tries, do not stop LinkedIn for the check", async () => {
  const { result, sent } = await searchRoles("offline", ["Offline A", "Offline B", "Offline C", "Data Analyst"]);
  expect(sent).toEqual([...["Offline A", "Offline B", "Offline C"].flatMap((q) => Array<string>(NETWORK_TRIES).fill(q)), "Data Analyst"]);
  expect(result.postings.map((p) => p.title)).toEqual(["Data Analyst"]);
  for (const w of result.warnings!) expect(w).toContain("ENOTFOUND");
});

test("the count is the check's: role searches and a company's searches add to one count, and a stop holds for both", async () => {
  const streak: Streak = { failed: 0 };
  await searchRoles("shared", ["Data Analyst", "Refused A", "Refused B"], streak);
  const { cli, root, asked } = fakeCli("shared");
  const read = (name: string) => {
    const company: Company = { name, aliases: [], careersUrl: null, robotsOverride: null };
    return readCompanyOnLinkedIn(cli, root, 30, { settings: ON, company, followed: [company], store: open(":memory:"), streak }, { days: 7 });
  };
  // The third failed search in a row is a company's; the next company's search is not sent.
  expect(await read("Refused Co")).toMatchObject({ kind: "error", message: expect.stringContaining("429") });
  expect(await read("Acme")).toMatchObject({ kind: "error", message: expect.stringMatching(/not sent/) });
  expect(asked().map((a) => a[a.indexOf("-q") + 1])).toEqual(["Data Analyst", "Refused A", "Refused B", "Refused Co"]);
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
