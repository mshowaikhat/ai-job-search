// A check takes the jobs outside the user's places out of the store (db dropOutOfPlace). What it takes can be had back:
// a copy of the store is written whole before any drop, at most once a day, and the newest three are kept. A job the
// user had scored is never taken. node:fs is wrapped so one test can cut a copy short, as a full disk does.
import { Database } from "bun:sqlite";
import { afterEach, expect, mock, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const real = { ...fs };
let cutShort = false;
mock.module("node:fs", () => ({
  ...real,
  writeFileSync: (path: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, ...rest: unknown[]) => {
    if (cutShort && String(path).includes("before-places")) {
      real.writeFileSync(path, (data as Uint8Array).subarray(0, 512));
      throw new Error("ENOSPC: no space left on device, write");
    }
    return (real.writeFileSync as (...a: unknown[]) => void)(path, data, ...rest);
  },
}));

const { getFilterResult, getJob, open, saveScores, startScoreRun } = await import("../server/db/index.ts");
const { followedSource } = await import("../server/discover/company.ts");
const { parsePreferences } = await import("../server/prefs.ts");
const { refreshSource } = await import("../server/refresh.ts");
type Store = ReturnType<typeof open>;

const BOARD = "https://boards.greenhouse.io/acme";
const TEXT = "Data Analyst. Build dashboards, write SQL, and work with the operations team on weekly reporting. ".repeat(6);
const COPY = /^jobs\.before-places.*\.db$/;

let dirs: string[] = [];
afterEach(() => {
  cutShort = false;
  for (const d of dirs.splice(0)) real.rmSync(d, { recursive: true, force: true });
});

// A store on disk and a followed board whose jobs are in Riyadh and Jeddah. `look` reads it for the places given;
// `lookUnplaced` reads it while it states no place for the jobs in Jeddah, so they are kept until they turn out to be there.
function board(jobs: { id: number; location: string }[]) {
  const dir = real.mkdtempSync(join(tmpdir(), "places-backup-"));
  dirs.push(dir);
  const store = open(join(dir, "jobs.db"));
  let stated = true;
  const method = { kind: "reader", vendor: "greenhouse", board: "acme", url: BOARD } as const;
  const source = followedSource(store, { name: "Acme", careersUrl: BOARD, robotsOverride: null }, {
    discover: async () => ({ method, trail: [] }),
    readReader: async () => ({ kind: "ok", postings: jobs.map(({ id, location }) => ({ source: "ats-search", url: `${BOARD}/jobs/${id}`, title: "Data Analyst", company: "Acme", location: stated || location === "Riyadh" ? location : null, description: TEXT })) }),
    readList: async () => ({ kind: "error", message: "no list" }) as never,
  });
  const look = (allowed: string[]) => {
    const parsed = parsePreferences({ roles: ["Data Analyst"], locations: { allowed } });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return refreshSource(store, source, parsed.prefs);
  };
  const lookUnplaced = async (allowed: string[]) => {
    stated = false;
    await look(allowed);
    stated = true;
  };
  const folder = join(dir, "backup");
  const copies = () => (real.existsSync(folder) ? real.readdirSync(folder).sort() : []);
  const count = (s: Store | Database) => ("db" in s ? s.db : s).query<{ n: number }, []>("SELECT count(*) AS n FROM jobs").get()!.n;
  const idOf = (n: number) => store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE url = ?").get(`${BOARD}/jobs/${n}`)!.id;
  return { store, look, lookUnplaced, folder, copies, count, idOf };
}

test("a job with a score is not taken out for its place; it stays, set aside", async () => {
  const b = board([{ id: 1, location: "Jeddah" }, { id: 2, location: "Jeddah" }]);
  await b.lookUnplaced(["Riyadh", "Abha"]);
  const scored = b.idOf(1);
  const run = startScoreRun(b.store, { runtime: "claude", model: "m", effort: null, lang: "en", jobs: 1 });
  saveScores(b.store, run, [{ jobId: scored, aiScore: 80, reasons: ["SQL"], gaps: [], summary: "Fits", lang: "en", guard: "clean" }]);
  await b.look(["Riyadh"]);
  expect(getJob(b.store, scored)).not.toBeNull();
  expect(getFilterResult(b.store, scored).failed).toEqual(["location"]);
  expect(b.count(b.store)).toBe(1);
  b.store.db.close();
});

test("before a drop the store is copied whole, at most once a day, and the newest three copies are kept", async () => {
  const b = board([{ id: 1, location: "Riyadh" }, { id: 2, location: "Jeddah" }, { id: 3, location: "Jeddah" }]);
  await b.lookUnplaced(["Riyadh", "Abha"]);
  expect(b.copies()).toEqual([]);
  await b.look(["Riyadh"]);
  const [first] = b.copies();
  expect(b.copies()).toHaveLength(1);
  expect(first).toMatch(COPY);
  const kept = new Database(join(b.folder, first!), { readonly: true });
  expect(b.count(kept)).toBe(3);
  kept.close();

  // Another drop the same day adds no copy.
  await b.lookUnplaced(["Riyadh", "Abha"]);
  await b.look(["Riyadh"]);
  expect(b.copies()).toEqual([first!]);

  // A day later it does, and only the newest three stay. Older copies are made to look older by their names.
  const older = ["2026-01-01T00-00-00Z", "2026-01-02T00-00-00Z", "2026-01-03T00-00-00Z"].map((at) => `jobs.before-places.${at}.db`);
  for (const name of older) real.copyFileSync(join(b.folder, first!), join(b.folder, name));
  real.renameSync(join(b.folder, first!), join(b.folder, "jobs.before-places.2026-01-04T00-00-00Z.db"));
  await b.lookUnplaced(["Riyadh", "Abha"]);
  await b.look(["Riyadh"]);
  const now = b.copies();
  expect(now).toHaveLength(3);
  expect(now.slice(0, 2)).toEqual(["jobs.before-places.2026-01-03T00-00-00Z.db", "jobs.before-places.2026-01-04T00-00-00Z.db"]);
  expect(now[2]! > "jobs.before-places.2026-01-04").toBe(true);
  b.store.db.close();
});

test("a copy cut short counts as no copy: nothing is dropped, and the next check writes a whole one and drops", async () => {
  const b = board([{ id: 1, location: "Riyadh" }, { id: 2, location: "Jeddah" }]);
  await b.lookUnplaced(["Riyadh", "Abha"]);
  cutShort = true;
  await b.look(["Riyadh"]);
  expect(b.count(b.store)).toBe(2);
  expect(b.copies().filter((n) => COPY.test(n))).toEqual([]);
  cutShort = false;
  await b.look(["Riyadh"]);
  expect(b.count(b.store)).toBe(1);
  const copies = b.copies();
  expect(copies).toHaveLength(1);
  const kept = new Database(join(b.folder, copies[0]!), { readonly: true });
  expect(b.count(kept)).toBe(2);
  kept.close();
  b.store.db.close();
});
