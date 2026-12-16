// What a LinkedIn posting stores: the text a page gives (only the description and the job's own facts, never the page's
// chrome), the facts it states, and the place and work mode read from them. The detail JSON is the real guest page of
// linkedin-search's tests (company and description invented), run through that CLI's own parser.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getJob, inboxEntries, open, syncVerdicts, textQueue, upsertJob, type JobInput } from "../server/db/index.ts";
import { certainKey } from "../server/dedup.ts";
import type { CompanyDeps } from "../server/discover/company.ts";
import { followedSource } from "../server/discover/company.ts";
import { enrichTexts, liveFetcher, type TextTarget } from "../server/enrich.ts";
import type { Outcome, Runner } from "../server/fetch/ladder.ts";
import { followedPlaces, linkedinCompanyLists, companySearches } from "../server/linkedin.ts";
import { refreshSource } from "../server/refresh.ts";
import { html, listRead } from "./fake_web.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { agoDay, normalizeLocation, statedWorkMode, workModeOf } from "../server/text.ts";

const DETAIL = readFileSync(join(import.meta.dir, "fixtures", "linkedin-detail.json"), "utf8");
const prefs = (raw: object): Preferences => {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};

// The ladder is never to be reached for a LinkedIn posting.
const NO_LADDER = {
  maxRung: "headless" as const,
  runner: { exec: () => Promise.reject(new Error("the page ladder was used")), http: () => Promise.reject(new Error("the page ladder was used")), daemonPid: () => null } satisfies Runner,
};
const detailRun = (calls: string[][] = []) => async (skill: string, args: string[]) => {
  calls.push([skill, ...args]);
  return { code: 0, stdout: DETAIL, stderr: "" };
};
const target = (over: Partial<TextTarget> = {}): TextTarget => ({
  id: "j", source: "company:Northwind Cloud", url: "https://www.linkedin.com/jobs/view/4400000001", portalId: null, title: "DevOps Engineer", ...over,
});

const CHROME = ["Join or sign in", "Sign in", "Email or phone", "Tailor my resume", "Am I a good fit", "Referrals increase", "Similar jobs", "Show more", "See who"];

test("a LinkedIn posting listed by a company's own source is read through linkedin-search, not as a page", async () => {
  const calls: string[][] = [];
  const out = await liveFetcher("/repo", NO_LADDER, { linkedin: true, run: detailRun(calls) })(target());
  expect(calls).toEqual([["linkedin-search", "detail", "https://www.linkedin.com/jobs/view/4400000001", "--print-sent", "--format", "json"]]);
  if (out.kind !== "ok") throw new Error(`${out.kind}: ${out.error}`);
  expect(out.via).toBe("detail");
  // The job's own facts, then the description; nothing of the page around it.
  expect(out.text.split("\n\n")[0]).toBe(
    "DevOps Engineer\nNorthwind Cloud in Riyadh, Saudi Arabia\nPosted: 3 days ago\nApplicants: Over 200 applicants\nJob type: Full-time\nSeniority: Mid-Senior level",
  );
  expect(out.text).toContain("Automate provisioning with Terraform and Ansible.");
  for (const chrome of CHROME) expect(out.text).not.toContain(chrome);
  expect(out.facts).toEqual({ location: "Riyadh, Saudi Arabia", employmentType: "full_time", postedAt: agoDay("3 days ago", new Date()) });
});

test("a country host's link is read the same way, and a link that is not a job page is not", async () => {
  const calls: string[][] = [];
  await liveFetcher("/repo", NO_LADDER, { linkedin: true, run: detailRun(calls) })(target({ url: "https://sa.linkedin.com/jobs/view/devops-engineer-at-northwind-4400000001" }));
  expect(calls[0]![0]).toBe("linkedin-search");
  await expect(liveFetcher("/repo", NO_LADDER, { linkedin: true, run: detailRun() })(target({ url: "https://www.linkedin.com/company/northwind", source: "company:Northwind Cloud" }))).rejects.toThrow("page ladder");
});

test("the facts a posting states reach the job: its kind of employment, place and day, and the filters judge them", async () => {
  const store = open(":memory:");
  const only = prefs({ employmentTypes: ["internship"] });
  const job: JobInput = { source: "company:Northwind Cloud", url: "https://www.linkedin.com/jobs/view/4400000001", company: "Northwind Cloud", title: "DevOps Engineer" };
  const { id } = upsertJob(store, job);
  expect(getJob(store, id)).toMatchObject({ location: null, employmentType: null, postedAt: null });
  const report = await enrichTexts(store, liveFetcher("/repo", NO_LADDER, { linkedin: true, run: detailRun() }), { prefs: only });
  expect(report).toMatchObject({ tried: 1, fetched: 1 });
  const stored = getJob(store, id)!;
  expect(stored).toMatchObject({ location: "Riyadh, Saudi Arabia", employmentType: "full_time", descriptionSource: "detail", workMode: null });
  expect(stored.postedAt).toBe(agoDay("3 days ago", new Date()));
  // The user wants internships only; the page says full-time, so the job is set aside for its type.
  expect(inboxEntries(store).find((e) => e.id === id)).toMatchObject({ group: "set_aside", setAside: { kind: "filter", filters: ["employment_type"] } });
});

test("a page that states no description is not a posting, whatever its facts", async () => {
  const run = async () => ({ code: 0, stdout: JSON.stringify({ ...JSON.parse(DETAIL), description: "Apply now." }), stderr: "" });
  expect(await liveFetcher("/repo", NO_LADDER, { linkedin: true, run: run })(target())).toMatchObject({ kind: "empty" });
});

test("a LinkedIn page stored whole by an older version is dropped on open and fetched again through detail", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-chrome-"));
  const path = join(dir, "jobs.db");
  try {
    const first = open(path);
    const chrome = `Join or sign in to find your next job. ${"Similar jobs ".repeat(60)}`;
    const { id } = upsertJob(first, { source: "company:Northwind Cloud", url: "https://www.linkedin.com/jobs/view/4400000001", company: "Northwind Cloud", title: "DevOps Engineer", description: chrome });
    const { id: other } = upsertJob(first, { source: "company:Acme", url: "https://careers.acme.sa/jobs/7", company: "Acme", title: "Cloud Engineer", description: chrome });
    first.db.query("UPDATE jobs SET description_source = 'page'").run();
    first.db.query("INSERT INTO job_enrich (job_id, state, error, tries, at) VALUES (?, 'failed', 'x', 3, ?)").run(id, new Date().toISOString());
    first.db.close();

    const again = open(path);
    expect(getJob(again, id)).toMatchObject({ description: null, descriptionSource: null });
    expect(textQueue(again).map((j) => j.id)).toContain(id);
    // A page read from the company's own site is not LinkedIn's chrome and stays.
    expect(getJob(again, other)!.description).toContain("Join or sign in");
    again.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const WORLDWIDE = "https://www.linkedin.com/jobs/northwind-cloud-jobs-worldwide?f_C=1000001&position=1&pageNum=0";
const listOf = (...ids: number[]) =>
  html(ids.map((id) => `<a href="https://www.linkedin.com/jobs/view/devops-engineer-at-northwind-cloud-${id}?refId=x">DevOps Engineer</a>`).join(""));
const page = (body: string): Outcome => ({ kind: "ok", rung: "plain", html: body, finalUrl: "https://www.linkedin.com/jobs/search/" });

test("a company's LinkedIn jobs list is read in the user's places, never worldwide (item 7)", async () => {
  const store = open(":memory:");
  expect(linkedinCompanyLists(WORLDWIDE, ["Riyadh, Saudi Arabia", "Eastern Province, Saudi Arabia", "Dammam, Saudi Arabia"])).toEqual([
    "https://www.linkedin.com/jobs/search/?f_C=1000001&location=Riyadh%2C+Saudi+Arabia",
    "https://www.linkedin.com/jobs/search/?f_C=1000001&location=Eastern+Province%2C+Saudi+Arabia",
  ]);
  expect(linkedinCompanyLists(WORLDWIDE, [])).toEqual(["https://www.linkedin.com/jobs/search/?f_C=1000001&location=Saudi+Arabia"]);
  expect(linkedinCompanyLists("https://jobs.acme.sa/search/?f_C=1", ["Riyadh"])).toBeNull();
  expect(linkedinCompanyLists("https://www.linkedin.com/company/northwind-cloud", ["Riyadh"])).toBeNull();

  const asked: string[] = [];
  const pages: Record<string, Outcome> = {
    "https://www.linkedin.com/jobs/search/?f_C=1000001&location=Riyadh%2C+Saudi+Arabia": page(listOf(4400000021, 4400000022)),
    "https://www.linkedin.com/jobs/search/?f_C=1000001&location=Jeddah%2C+Saudi+Arabia": page(listOf(4400000022, 4400000023)),
  };
  const deps: CompanyDeps = {
    discover: async () => ({ method: { kind: "list", url: WORLDWIDE, vendor: null }, trail: [] }),
    readReader: async () => ({ kind: "error", message: "not a reader" }),
    readList: async (url) => {
      asked.push(url);
      return listRead(pages[url] ?? { kind: "error", rung: "plain", message: "HTTP 404" });
    },
    places: ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia", "Dhahran, Saudi Arabia"],
  };
  const source = followedSource(store, { name: "Northwind Cloud", careersUrl: "https://www.linkedin.com/company/northwind-cloud", robotsOverride: null }, deps);
  const result = await source.run({ days: 14 });
  // The worldwide list is never asked for; a place that cannot be read is a warning, and a job in two places is one.
  expect(asked.every((url) => !url.includes("worldwide"))).toBe(true);
  expect(asked).toHaveLength(3);
  if (result.kind !== "ok") throw new Error(result.message);
  expect(result.postings.map((p) => certainKey(p)).sort()).toEqual(["linkedin:4400000021", "linkedin:4400000022", "linkedin:4400000023"]);
  expect(result.warnings).toHaveLength(1);
});

test("a place reads one way: repeats and a region that only repeats its city are left out", () => {
  const cases: [string, string][] = [
    ["Riyadh, Riyadh, Saudi Arabia", "Riyadh, Saudi Arabia"],
    ["Riyadh, Riyadh Region, Saudi Arabia", "Riyadh, Saudi Arabia"],
    ["Dammam, Eastern Province, Saudi Arabia", "Dammam, Saudi Arabia"],
    ["Al Khobar, Eastern, Saudi Arabia", "Al Khobar, Saudi Arabia"],
    ["Jeddah, Makkah Region, Saudi Arabia", "Jeddah, Saudi Arabia"],
    ["Riyadh, Saudi Arabia", "Riyadh, Saudi Arabia"],
    ["Riyadh Region, Saudi Arabia", "Riyadh Region, Saudi Arabia"],
    ["Eastern Region, Saudi Arabia", "Eastern Region, Saudi Arabia"],
    ["Saudi Arabia", "Saudi Arabia"],
    ["Remote", "Remote"],
    ["Berlin, Berlin, Germany", "Berlin, Germany"],
    ["الرياض، الرياض، السعودية", "الرياض، السعودية"],
  ];
  for (const [raw, clean] of cases) expect([raw, normalizeLocation(raw)?.replace("، ", "، ")]).toEqual([raw, clean.replace("، ", ", ")]);
  expect(normalizeLocation("  ")).toBeNull();
  expect(normalizeLocation(null)).toBeNull();
});

test("a stored job's place is normalised when the file is opened and when a job is stored", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-places-"));
  const path = join(dir, "jobs.db");
  try {
    const first = open(path);
    const { id } = upsertJob(first, { source: "linkedin-search", url: "https://www.linkedin.com/jobs/view/4400000002", company: "Acme", title: "Cloud Engineer", location: "Riyadh, Riyadh, Saudi Arabia" });
    expect(getJob(first, id)!.location).toBe("Riyadh, Saudi Arabia");
    first.db.query("UPDATE jobs SET location = 'Dammam, Dammam, Saudi Arabia'").run();
    first.db.close();
    const again = open(path);
    expect(getJob(again, id)!.location).toBe("Dammam, Saudi Arabia");
    again.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one job LinkedIn lists under three ids, one per city, is one row with its places (item 47 of the owner's second-device notes)", () => {
  const store = open(":memory:");
  const wanted = prefs({ roles: ["Platform Engineer"], locations: { allowed: ["Eastern Province", "Riyadh", "Jeddah"] } });
  const city = (place: string, id: number): JobInput => ({
    source: "linkedin-search", url: `https://www.linkedin.com/jobs/view/${id}`, company: "Datamatics Technologies", title: "Platform Engineer", location: place,
  });
  for (const job of [city("Dammam, Eastern, Saudi Arabia", 4400000011), city("Riyadh, Riyadh, Saudi Arabia", 4400000012), city("Jeddah, Makkah, Saudi Arabia", 4400000013)]) upsertJob(store, job);
  syncVerdicts(store, wanted);
  const rows = inboxEntries(store);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ group: "main", location: "Dammam, Saudi Arabia", places: ["Riyadh, Saudi Arabia", "Jeddah, Makkah, Saudi Arabia"] });
});

test("a posting's work mode is read from a line that names it or a phrase that says it of the job, and from nothing vaguer", () => {
  expect(statedWorkMode("Work mode: Hybrid\n\nBuild things.")).toBe("hybrid");
  expect(statedWorkMode("Workplace type: On-site")).toBe("onsite");
  expect(statedWorkMode("We offer a hybrid working model for staff in Riyadh.")).toBe("hybrid");
  expect(statedWorkMode("This is a fully remote position.")).toBe("remote");
  // About the work, not the place; said of another job; denied; or said two ways.
  expect(statedWorkMode("Manage cloud and hybrid infrastructure and remote teams.")).toBeNull();
  expect(statedWorkMode("This is not a remote role.")).toBeNull();
  expect(statedWorkMode("Fully remote position, or an on-site role in Riyadh.")).toBeNull();
  expect(statedWorkMode(null)).toBeNull();
  // The title and place still come first.
  expect(workModeOf({ title: "Cloud Engineer (Hybrid)", location: null, description: "This is a fully remote position." })).toBe("hybrid");
  expect(workModeOf({ title: "Cloud Engineer", location: "Riyadh", description: "Work mode: Hybrid" })).toBe("hybrid");
});

test("the day a posting's own words name is counted back from today", () => {
  const now = new Date(2026, 11, 3, 15, 0);
  expect(agoDay("3 days ago", now)).toBe("2026-11-30");
  expect(agoDay("3 weeks ago", now)).toBe("2026-11-12");
  expect(agoDay("1 month ago", now)).toBe("2026-11-03");
  expect(agoDay("5 hours ago", now)).toBe("2026-12-03");
  expect(agoDay("Reposted 2 weeks ago", now)).toBe("2026-11-19");
  expect(agoDay("recently", now)).toBeNull();
  expect(agoDay(null, now)).toBeNull();
});

const PLACES = ["Riyadh, Saudi Arabia", "Eastern Province, Saudi Arabia", "Dammam, Saudi Arabia"];

test("a company's LinkedIn jobs are read in the same places whether its link is a LinkedIn list or the careers page failed", () => {
  const lists = linkedinCompanyLists(WORLDWIDE, PLACES)!.map((u) => new URL(u).searchParams.get("location"));
  const searches = companySearches({ ...prefs({}).linkedin, locations: PLACES }, { name: "Northwind Cloud" } as never).map((s) => s.location);
  // One answer for both, and a region covers its city.
  expect(lists).toEqual(followedPlaces(PLACES));
  expect(searches).toEqual(followedPlaces(PLACES));
  expect(followedPlaces(PLACES)).toEqual(["Riyadh, Saudi Arabia", "Eastern Province, Saudi Arabia"]);
  expect(followedPlaces([])).toEqual(["Saudi Arabia"]);
});

test("a LinkedIn job reached through a company is read through linkedin-search, never opened as a whole page", async () => {
  const store = open(":memory:");
  const url = (id: number) => `https://www.linkedin.com/jobs/view/devops-engineer-at-northwind-cloud-${id}`;
  const opened: string[] = [];
  const cloud = { name: "Northwind Cloud", careersUrl: "https://careers.northwind.example/jobs", robotsOverride: null };
  const base: CompanyDeps = {
    discover: async () => ({ method: { kind: "list", url: cloud.careersUrl, vendor: null }, trail: [] }),
    readReader: async () => ({ kind: "error", message: "not a reader" }),
    readList: async () => listRead({ kind: "ok", rung: "plain", html: html(""), finalUrl: cloud.careersUrl }),
    worth: () => true,
    readPosting: async (u) => {
      opened.push(u);
      return { text: "a whole LinkedIn page", location: null, locationFrom: null, postedAt: null };
    },
  };

  // 1. The careers page lists nothing, so the company's LinkedIn jobs (the fallback) are its postings.
  const fallback: CompanyDeps = {
    ...base,
    readLinkedIn: async () => ({ kind: "ok", postings: [{ source: "linkedin-search", url: url(4400000031), title: "DevOps Engineer", company: cloud.name }] }),
  };
  await refreshSource(store, followedSource(store, cloud, fallback), prefs({}));

  // 2. The link is a LinkedIn list: its job links are the postings, and fill must leave them to the reader as well.
  const other = { name: "Contoso", careersUrl: "https://www.linkedin.com/company/contoso", robotsOverride: null };
  const listed: CompanyDeps = {
    ...base,
    discover: async () => ({ method: { kind: "list", url: "https://www.linkedin.com/jobs/contoso-jobs-worldwide?f_C=7", vendor: null }, trail: [] }),
    readList: async (u) => listRead({ kind: "ok", rung: "plain", html: listOf(4400000041), finalUrl: u }),
    places: ["Riyadh, Saudi Arabia"],
  };
  await refreshSource(store, followedSource(store, other, listed), prefs({}));

  expect(opened).toEqual([]);
  const ids = [...store.db.query<{ id: string; url: string }, []>("SELECT id, url FROM jobs").all()];
  expect(ids).toHaveLength(2);
  for (const { id } of ids) expect(getJob(store, id)).toMatchObject({ description: null });

  // The text step then reads each through linkedin-search; the page ladder is never reached.
  const calls: string[][] = [];
  const report = await enrichTexts(store, liveFetcher("/repo", NO_LADDER, { linkedin: true, run: detailRun(calls) }), { prefs: prefs({}), pace: (_request, send) => send(() => {}) });
  expect(report).toMatchObject({ tried: 2, fetched: 2 });
  expect(calls.map((c) => c.slice(0, 2))).toEqual([["linkedin-search", "detail"], ["linkedin-search", "detail"]]);
  for (const { id } of ids) expect(getJob(store, id)).toMatchObject({ descriptionSource: "detail" });
});
