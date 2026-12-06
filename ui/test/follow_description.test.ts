// "Follow a company" with text that is not a link: the AI the person chose reads it once, and a description comes back
// as companies to pick from while a name is followed at once. A link that is one job's posting is never a careers page
// or a register-interest door. The AI runner is a fake here; no test calls a model or reaches a site.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { fakeDeps, fixtureWorkspace, FIXTURE_COMPANY } from "../scripts/fixture_workspace.ts";
import { createApi, type ApiDeps, type FollowChoices, type FollowedCompany } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { getCompanySource, open } from "../server/db/index.ts";
import { liveDescriber } from "../server/discover/describe.ts";
import { discover, type DiscoverStart } from "../server/discover/discover.ts";
import { postingPage } from "../server/discover/posting.ts";
import type { ScoringChoice } from "../server/scoring/runtimes.ts";
import type { BatchCall, BatchRunner } from "../server/scoring/score.ts";
import { fakeWeb, html, type FakePage } from "./fake_web.ts";
import { runTask } from "./task_helper.ts";

const CHOICE: ScoringChoice = { runtime: "claude", model: "haiku", effort: null };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

// A fake AI runner that answers every call with `answer` and keeps what it was sent.
function fakeAi(answer: unknown) {
  const calls: BatchCall[] = [];
  const runner: BatchRunner = async (call) => {
    calls.push(call);
    return { answer, usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } };
  };
  return { calls, describe: liveDescriber(() => runner, () => true) };
}

const NO_AI = fakeAi(null);
const noDiscovery: ApiDeps["discover"] = async () => {
  throw new Error("discovery must not run");
};

function setup(deps: Partial<ApiDeps>, choice: ScoringChoice | null = CHOICE) {
  const { ws, cleanup } = fixtureWorkspace();
  writeFileSync(ws.prefs, JSON.stringify({ scoring: choice }));
  const api = createApi(ws, { ...fakeDeps(), ...deps });
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const follow = (start: Record<string, unknown>) => runTask<FollowedCompany | FollowChoices | { code: string }>(app, { kind: "follow", ...start });
  const file = () => JSON.parse(readFileSync(ws.companies, "utf8")) as unknown[];
  return { ws, follow, file };
}

test("a description comes back as companies to pick from, with their websites and why, and nothing is followed", async () => {
  const ai = fakeAi({
    kind: "many",
    companies: [
      { name: "Lendo", website: "https://www.lendo.sa/en", reason: "Lends to small businesses online." },
      { name: "Tamara", website: "tamara.co", reason: "A buy now, pay later app." },
      { name: "Example Co", website: "", reason: "Already on your list." },
    ],
  });
  const { follow, file } = setup({ describe: ai.describe, discover: noDiscovery });
  const { status, body } = await follow({ query: "fintech saudi companies" });
  expect(status).toBe(200);
  expect(body).toEqual({
    kind: "choices",
    query: "fintech saudi companies",
    companies: [
      { name: "Lendo", site: "lendo.sa", why: "Lends to small businesses online.", followed: false },
      { name: "Tamara", site: "tamara.co", why: "A buy now, pay later app.", followed: false },
      { name: "Example Co", site: null, why: "Already on your list.", followed: true },
    ],
  });
  expect(file()).toEqual([FIXTURE_COMPANY]);
  expect(ai.calls).toHaveLength(1);
  expect(JSON.parse(ai.calls[0]!.input)).toEqual({ text: "fintech saudi companies" });
});

test("a description the AI finds nothing for is said so, and nothing is followed", async () => {
  const { follow, file } = setup({ describe: fakeAi({ kind: "many", companies: [] }).describe, discover: noDiscovery });
  expect((await follow({ query: "underwater basket weaving firms" })).body).toMatchObject({ code: "no_fit" });
  expect(file()).toEqual([FIXTURE_COMPANY]);
});

test("a single name is followed at once, its careers page found from the website the AI gave", async () => {
  const seen: DiscoverStart[] = [];
  const careers = "https://lendo.sa/careers";
  const ai = fakeAi({ kind: "one", companies: [{ name: "Lendo", website: "lendo.sa", reason: "" }] });
  const { follow, file } = setup({
    describe: ai.describe,
    discover: async (start) => (seen.push(start), { method: { kind: "list", url: careers, vendor: null }, trail: [{ url: careers, depth: 0, result: "ok", jobLinks: 4 }] }),
  });
  expect((await follow({ query: "Lendo" })).body).toMatchObject({ kind: "followed", name: "Lendo", careersUrl: careers, added: true });
  expect(seen).toEqual([{ name: "Lendo", site: "lendo.sa" }]);
  expect(file()).toEqual([FIXTURE_COMPANY, { name: "Lendo", careers_url: careers }]);
});

test("a company picked from a description is followed by name with no AI call", async () => {
  const seen: DiscoverStart[] = [];
  const { follow, file } = setup({
    describe: async () => {
      throw new Error("the AI must not be asked about a picked company");
    },
    discover: async (start) => (seen.push(start), { method: { kind: "reader", vendor: "greenhouse", board: "tamara", url: "https://job-boards.greenhouse.io/tamara" }, trail: [] }),
  });
  expect((await follow({ query: "Tamara", pick: { site: "https://tamara.co/" } })).body).toMatchObject({ kind: "followed", name: "Tamara", added: true });
  expect(seen).toEqual([{ name: "Tamara", site: "tamara.co" }]);
  expect(file()).toHaveLength(2);
});

test("with no AI chosen, what was typed is looked up as one name, as before", async () => {
  const seen: DiscoverStart[] = [];
  const { follow } = setup({
    describe: NO_AI.describe,
    discover: async (start) => (seen.push(start), { method: { kind: "list", url: "https://sample.sa/jobs", vendor: null }, trail: [] }),
  }, null);
  expect((await follow({ query: "Sample Bank" })).body).toMatchObject({ kind: "followed", name: "Sample Bank" });
  expect(seen).toEqual([{ name: "Sample Bank" }]);
  expect(NO_AI.calls).toHaveLength(0);
});

test("an AI that does not answer ends the follow as the AI's failure, with nothing followed", async () => {
  const { follow, file } = setup({ describe: liveDescriber(() => async () => Promise.reject(new Error("claude exited with code 1")), () => true), discover: noDiscovery });
  expect((await follow({ query: "telecom companies" })).body).toMatchObject({ code: "ai_failed" });
  expect(file()).toEqual([FIXTURE_COMPANY]);
});

// One job's posting, as fresme.com serves them: a title, the sections of a posting, and a form that takes a CV.
const POSTING_URL = "https://www.fresme.example/sa/careers/junior-erp-sales-executive-saudi-arabia";
const posting = (more = "") => html(`
  <nav><a href="/sa/">Home</a>${more}</nav>
  <h1>Junior ERP Sales Executive - Saudi Arabia</h1>
  <h2>Responsibilities</h2><p>Sell ERP licences to small businesses in Riyadh.</p>
  <h2>Requirements</h2><p>Two years of sales experience.</p>
  <form method="post" action="/sa/careers/junior-erp-sales-executive-saudi-arabia/apply">
    <input type="text" name="name"><input type="email" name="email"><input type="file" name="cv"><button>Apply now</button>
  </form>
  <footer>© 2026 Fresme Fintech</footer>`).replace("<html>", "<html><head><title>Junior ERP Sales Executive | Fresme</title></head>");
const CAREERS = "https://www.fresme.example/sa/careers";
const careersList = html(`<h1>Careers at Fresme</h1><a href="/sa/careers/job/1001">Accountant</a><a href="/sa/careers/job/1002">Sales Executive</a>`);

function postingApp(site: Record<string, FakePage>, results: string[] = []) {
  const web = fakeWeb(site);
  return setup({
    describe: NO_AI.describe,
    discover: (start) => discover(start, { runner: web.runner, maxRung: "plain", search: async () => results }),
  }, null);
}

const doorsOf = (ws: { db: string; repo: string }, name: string) => {
  const store = open(ws.db, ws.repo);
  try {
    return getCompanySource(store, name)?.doors ?? [];
  } finally {
    store.db.close();
  }
};

test("a link to one job's posting is never followed as a careers page or a door: the company's careers page is followed instead", async () => {
  const { ws, follow, file } = postingApp({ [POSTING_URL]: { plain: posting(`<a href="/sa/careers">Careers</a>`) }, [CAREERS]: { plain: careersList } });
  const { body } = await follow({ query: POSTING_URL });
  expect(body).toMatchObject({ kind: "followed", careersUrl: CAREERS, found: "list", fromPosting: true });
  const followed = file()[1] as { name: string; careers_url: string };
  expect(followed.careers_url).toBe(CAREERS);
  expect(doorsOf(ws, followed.name).map((d) => d.url).filter((u) => u.startsWith(POSTING_URL))).toEqual([]);
});

test("a link to one job's posting that leads to no careers page is refused as a posting, and nothing is stored", async () => {
  const { follow, file } = postingApp({ [POSTING_URL]: { plain: posting() } });
  expect((await follow({ query: POSTING_URL })).body).toMatchObject({ code: "posting" });
  expect(file()).toEqual([FIXTURE_COMPANY]);
});

test("a posting is told from a careers page by its own data, or by an address that names one job and a posting's sections", () => {
  expect(postingPage(posting(), POSTING_URL)).toBe(true);
  const ld = (n: number) => `<script type="application/ld+json">${JSON.stringify(Array.from({ length: n }, () => ({ "@type": "JobPosting", title: "Analyst" })))}</script>`;
  expect(postingPage(html(`${ld(1)}<p>Analyst in Riyadh</p>`), "https://acme.example/opportunity?id=7")).toBe(true);
  // A careers page that describes a list of jobs for search engines, or lists them, is no posting.
  expect(postingPage(html(ld(3)), CAREERS)).toBe(false);
  expect(postingPage(careersList, CAREERS)).toBe(false);
  // A careers page with an anchor and the words a careers page uses is no posting either.
  expect(postingPage(html("<h2>Join us</h2><p>Requirements for every role: curiosity. Our responsibilities to you.</p>"), "https://www.lendo.sa/en/careers#Section--join")).toBe(false);
});

// The owner's case with no AI chosen: the text is looked up as a name, and the posting the search finds is not filed
// under it as a door.
test("a posting a name search turns up is no register-interest door for that name", async () => {
  const { follow, file } = postingApp({ [POSTING_URL]: { plain: posting() } }, [POSTING_URL]);
  expect((await follow({ query: "fintech saudi companies" })).body).toMatchObject({ code: "not_found" });
  expect(file()).toEqual([FIXTURE_COMPANY]);
});
