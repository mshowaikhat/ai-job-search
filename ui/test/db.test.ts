import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getHistory, getJob, getSkip, getStatus, IllegalTransition, open, setStatus, skip, upsertJob, type Store } from "../server/db/index.ts";
import { PYTHON } from "../server/python.ts";
import { TRACKER_HEADER, writeDrafted } from "../scripts/tracker_write.ts";

const repos: string[] = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(): { repo: string; store: Store; tracker: string; seen: string } {
  const repo = mkdtempSync(join(tmpdir(), "ksa-db-"));
  repos.push(repo);
  return {
    repo,
    store: open(":memory:", repo),
    tracker: join(repo, "job_search_tracker.csv"),
    seen: join(repo, "job_scraper", "seen_jobs.json"),
  };
}

const JOB = {
  source: "bayt",
  url: "https://jobs.example.sa/posting/48213377?utm_source=feed#apply",
  company: "Acme Riyadh",
  title: "Data Analyst",
  location: "Riyadh",
};

const read = (path: string) => readFileSync(path, "utf8");
// The local day, as the tracker writes it. Read before and after a write, it brackets the row's date even when midnight
// falls between them.
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const jobCount = (store: Store) => store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM jobs").get()!.n;

test("the schema applies twice without error", () => {
  const { repo } = setup();
  const path = join(repo, "jobs.db");
  open(path, repo).db.close();
  const { db } = open(path, repo);
  expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(1);
  db.close();
});

test("saved -> drafted writes one tracker row, adds the job to seen_jobs.json and records history", () => {
  const { store, tracker, seen } = setup();
  const id = upsertJob(store, JOB).id;
  setStatus(store, id, "saved");
  setStatus(store, id, "drafted", { fit_rating: "78", cv_file: "cv/main_acme_analyst.tex" });

  const lines = read(tracker).split("\n");
  expect(lines[0]).toBe(TRACKER_HEADER.join(","));
  expect(lines.filter(Boolean)).toHaveLength(2);
  const row = Object.fromEntries(TRACKER_HEADER.map((name, i) => [name, lines[1]!.split(",")[i]]));
  expect(row).toMatchObject({ company: "Acme Riyadh", role: "Data Analyst", status: "drafted", fit_rating: "78", source: JOB.url });

  expect(id).toBe("url:https://jobs.example.sa/posting/48213377");
  const entry = JSON.parse(read(seen)).seen["acme-riyadh_data-analyst"];
  expect(entry).toMatchObject({ title: "Data Analyst", company: "Acme Riyadh", url: JOB.url, status: "new", portal: "bayt" });

  expect(getStatus(store, id)).toBeNull();
  expect(getHistory(store, id).map(({ from, to }) => [from, to])).toEqual([[null, "new"], ["new", "saved"], ["saved", "drafted"]]);
});

test("writing the same job twice leaves both files byte-identical", () => {
  const { repo, store, tracker, seen } = setup();
  const id = upsertJob(store, JOB).id;
  setStatus(store, id, "drafted");
  const first = [readFileSync(tracker), readFileSync(seen)];
  setStatus(store, id, "drafted");
  const job = { upstreamKey: getJob(store, id)!.upstreamKey, company: JOB.company, title: JOB.title, url: JOB.url, source: JOB.source, firstSeen: "2026-11-30", postedAt: null };
  writeDrafted({ repo, job, today: "2026-12-25" });
  expect([readFileSync(tracker), readFileSync(seen)]).toEqual(first);
  expect(getHistory(store, id).filter((h) => h.to === "drafted")).toHaveLength(1);
});

test("existing tracker rows, seen_jobs entries and CRLF endings survive", () => {
  const { repo, store, tracker, seen } = setup();
  const legacyHeader = TRACKER_HEADER.slice(0, -1).join(",");
  const rows = [
    "2026-10-01,Acme Riyadh,Energy,Data Analyst,,portal,rejected,,70,2026-10-20 rejected,cv/a.tex,cover_letters/a.tex,https://old.example.sa/1",
    "2026-10-05,Globex,Retail,Buyer,,online,applied,,64,,cv/b.tex,cover_letters/b.tex,",
  ];
  writeFileSync(tracker, [legacyHeader, ...rows].join("\r\n") + "\r\n");
  mkdirSync(join(repo, "job_scraper"));
  const existing = { seen: { "globex_buyer": { title: "Buyer", company: "Globex", url: "https://globex.example/1", status: "ranked", rank_score: 64 } } };
  writeFileSync(seen, (JSON.stringify(existing, null, 2) + "\n").replace(/\n/g, "\r\n"));

  const id = upsertJob(store, JOB).id;
  const before = localDay();
  setStatus(store, id, "drafted");
  const after = localDay();

  const csv = read(tracker);
  expect(csv.replace(/\r\n/g, "")).not.toContain("\n");
  const lines = csv.split("\r\n");
  expect(lines.slice(0, 3)).toEqual([legacyHeader + ",deadline", ...rows]);
  expect([before, after]).toContain(lines[3]!.slice(0, 10));
  expect(lines[3]).toContain(",Acme Riyadh,,Data Analyst,,,drafted,");
  expect(lines[4]).toBe("");

  const json = read(seen);
  expect(json.replace(/\r\n/g, "")).not.toContain("\n");
  const doc = JSON.parse(json);
  expect(Object.keys(doc.seen)).toEqual(["globex_buyer", "acme-riyadh_data-analyst"]);
  expect(doc.seen.globex_buyer).toEqual(existing.seen.globex_buyer);
});

test("an open row for the same company and role is left alone", () => {
  const { store, tracker } = setup();
  const before = TRACKER_HEADER.join(",") + "\n2026-11-01,ACME RIYADH,,data analyst,,,applied,,,,,,,\n";
  writeFileSync(tracker, before);
  setStatus(store, upsertJob(store, JOB).id, "drafted");
  expect(read(tracker)).toBe(before);
});

test("postings that share a company and title but not a vendor id or URL are separate jobs", () => {
  const { store } = setup();
  const ids = [
    upsertJob(store, { ...JOB, url: "https://boards.greenhouse.io/acme/jobs/1001", location: "Riyadh" }).id,
    upsertJob(store, { ...JOB, url: "https://boards.greenhouse.io/acme/jobs/1002", location: "Dhahran" }).id,
    upsertJob(store, { ...JOB, url: "https://careers.acme.sa/x", vendorKey: "successfactors:acme/1" }).id,
    upsertJob(store, { ...JOB, url: "https://careers.acme.sa/x", vendorKey: "successfactors:acme/2" }).id,
    upsertJob(store, { ...JOB, url: "https://jobs.example.sa/posting/1" }).id,
    upsertJob(store, { ...JOB, url: "https://jobs.example.sa/posting/2" }).id,
  ];
  expect(new Set(ids).size).toBe(6);
  expect(new Set(ids.map((id) => getJob(store, id)!.upstreamKey))).toEqual(new Set(["acme-riyadh_data-analyst"]));
});

test("the same posting seen twice, through tracking noise, is one job", () => {
  const { store } = setup();
  const first = upsertJob(store, JOB);
  const again = upsertJob(store, { ...JOB, url: "https://jobs.example.sa/posting/48213377/?gclid=9", title: "Data Analyst (Riyadh)" });
  expect([first.created, again.created, again.id]).toEqual([true, false, first.id]);
  expect(jobCount(store)).toBe(1);
});

// apply.md Step 6b matches tracker rows on company and role, and an open match
// is the same application: upstream holds one open row per company and role.
// The second draft therefore adds no row and no seen_jobs.json entry, while the
// DB keeps both postings as their own drafted jobs.
test("two saved postings with one company and title both drafted share the one open tracker row", () => {
  const { store, tracker, seen } = setup();
  const riyadh = upsertJob(store, { ...JOB, url: "https://boards.greenhouse.io/acme/jobs/1001" }).id;
  const dhahran = upsertJob(store, { ...JOB, url: "https://boards.greenhouse.io/acme/jobs/1002", location: "Dhahran" }).id;
  for (const id of [riyadh, dhahran]) setStatus(store, id, "saved");
  setStatus(store, riyadh, "drafted");
  const after = [read(tracker), read(seen)];
  setStatus(store, dhahran, "drafted");

  expect([read(tracker), read(seen)]).toEqual(after);
  expect(read(tracker).split("\n").filter(Boolean)).toHaveLength(2);
  expect(read(tracker)).toContain(",https://boards.greenhouse.io/acme/jobs/1001,");
  expect(Object.keys(JSON.parse(read(seen)).seen)).toEqual(["acme-riyadh_data-analyst"]);
  expect([getStatus(store, riyadh), getStatus(store, dhahran)]).toEqual([null, null]);
  expect(getHistory(store, dhahran).at(-1)).toMatchObject({ from: "saved", to: "drafted" });
});

test("commas, double quotes and line breaks are stripped from free text", () => {
  const { store, tracker } = setup();
  const id = upsertJob(store, { ...JOB, company: 'Acme, "Riyadh" Branch', title: "Data Analyst,\r\nSenior" }).id;
  setStatus(store, id, "drafted", { sector: "Oil, Gas" });
  const row = read(tracker).split("\n")[1]!.split(",");
  expect(row).toHaveLength(TRACKER_HEADER.length);
  expect(row[1]).toBe("Acme Riyadh Branch");
  expect(row[2]).toBe("Oil Gas");
  expect(row[3]).toBe("Data Analyst Senior");
});

test("skipped -> drafted is rejected and writes nothing", () => {
  const { store, tracker, seen } = setup();
  const id = upsertJob(store, JOB).id;
  skip(store, id, ["salary"]);
  expect(() => setStatus(store, id, "drafted")).toThrow(IllegalTransition);
  expect(getStatus(store, id)).toBe("skipped");
  expect(existsSync(tracker) || existsSync(seen)).toBe(false);
});

test("skip reasons and the note round-trip, and leaving skipped clears them", () => {
  const { store } = setup();
  const id = upsertJob(store, JOB).id;
  skip(store, id, ["seniority", "location", "seniority"], "Wants 10 years; Jeddah only");
  expect(getSkip(store, id)).toEqual({ reasons: ["location", "seniority"], note: "Wants 10 years; Jeddah only" });
  skip(store, id, ["salary"]);
  expect(getSkip(store, id)).toEqual({ reasons: ["salary"], note: null });
  setStatus(store, id, "saved");
  expect(getSkip(store, id)).toEqual({ reasons: [], note: null });
  expect(getHistory(store, id).map((h) => h.to)).toEqual(["new", "skipped", "saved"]);
});

test("a failed tracker write rolls the status back", () => {
  const { store, tracker } = setup();
  writeFileSync(tracker, "date,role,status\n");
  const id = upsertJob(store, JOB).id;
  setStatus(store, id, "saved");
  expect(() => setStatus(store, id, "drafted")).toThrow("no company column");
  expect(getStatus(store, id)).toBe("saved");
});

// Starts Python, whose start-up alone can take seconds on a loaded Windows machine.
test("upstream's Python readers accept what the writer produced", () => {
  const { store, repo } = setup();
  setStatus(store, upsertJob(store, { ...JOB, company: "أرامكو السعودية", title: "مهندس بيانات" }).id, "drafted");
  const code = [
    "import csv, json, sys",
    `sys.path.insert(0, ${JSON.stringify(join(import.meta.dir, "..", "..", "tools"))})`,
    "from pathlib import Path",
    "from rank_state import load_state, tracker_pairs",
    "repo = Path(sys.argv[1])",
    "state = repo / 'job_scraper' / 'seen_jobs.json'",
    "doc, seen = load_state(state)",
    "text = state.read_bytes().decode('utf-8').replace('\\r\\n', '\\n')",
    "assert text == json.dumps(doc, indent=2, ensure_ascii=False) + '\\n', 'not rank_state format'",
    "rows = list(csv.DictReader((repo / 'job_search_tracker.csv').open(encoding='utf-8-sig', newline='')))",
    "assert len(rows) == 1 and rows[0]['status'] == 'drafted' and rows[0]['deadline'] == '', rows",
    "assert len(tracker_pairs(repo / 'job_search_tracker.csv')) == 1",
    "print('ok')",
  ].join("\n");
  const run = Bun.spawnSync([PYTHON, "-I", "-c", code, repo], { windowsHide: true });
  expect(run.stderr.toString()).toBe("");
  expect(run.stdout.toString().trim()).toBe("ok");
}, 30000);

test("a stored job round-trips the source's remote flag", () => {
  const { store } = setup();
  const flagged = upsertJob(store, { ...JOB, remote: true }).id;
  const unsaid = upsertJob(store, { ...JOB, url: "https://jobs.example.sa/posting/2" }).id;
  const office = upsertJob(store, { ...JOB, url: "https://jobs.example.sa/posting/3", remote: false }).id;
  expect([flagged, unsaid, office].map((id) => getJob(store, id)!.remote)).toEqual([true, null, false]);
});
