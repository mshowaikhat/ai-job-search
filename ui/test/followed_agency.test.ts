// A staffing agency the person follows on purpose, because it lists real jobs in their region: its jobs are a choice,
// not noise. The Inbox orders them like a named employer's and still marks them as an agency's; an agency the person
// does not follow stays below every named employer.
import { afterAll, expect, test } from "bun:test";
import { createApi } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import type { InboxEntry, InboxView } from "../server/db/index.ts";
import { fakeDeps, fixtureWorkspace, type FixtureJob } from "../scripts/fixture_workspace.ts";

const said = (en: string) => ({ en, ar: en });
const fits = (score: number) => ({ score, reasons: [said("Matches your SQL")], gaps: [], summary: said("A summary") });
const POSTING = "About the role\nYou will build dashboards and reports for the business teams.\n\nWhat you need\n- SQL and Power BI\n";
const posting = (company: string, title: string, score: number, linkedin = false): FixtureJob => ({
  title, company, location: "Riyadh", postedDaysAgo: 2, foundDaysAgo: 1, description: POSTING, score: fits(score), linkedin,
});

const { ws, cleanup } = fixtureWorkspace({
  followed: [
    { name: "Northwind Staffing", careers_url: "https://careers.northwind-staffing.example/jobs" },
    { name: "Contoso Bank", careers_url: "https://careers.contoso-bank.example/jobs" },
  ],
  prefs: { roles: ["Data Analyst"], locations: { allowed: ["Riyadh"] } },
  inbox: [
    // A score of 45 or more lands under Today, a weak one (30 to 44) under the lower matches.
    posting("Fabrikam Recruitment", "Data Analyst (Fabrikam)", 95, true),
    posting("Contoso Bank", "Data Analyst (Contoso)", 70),
    posting("Northwind Staffing", "Senior Data Analyst (Northwind)", 90),
    posting("Fabrikam Recruitment", "Junior Data Analyst (Fabrikam)", 44, true),
    posting("Contoso Bank", "Junior Data Analyst (Contoso)", 35),
    posting("Northwind Staffing", "Junior Data Analyst (Northwind)", 40),
  ],
  scoring: { runtime: "claude", model: "sonnet", effort: null },
});
const api = createApi(ws, fakeDeps());
const app = createApp({ api: api.routes });
afterAll(() => {
  api.close();
  cleanup();
});

const seen = (jobs: readonly InboxEntry[]) => jobs.map((j) => [j.title, j.agency]);

test("a followed agency's jobs are ordered like a named employer's and still marked; an unfollowed agency's stay last", async () => {
  const view = (await (await app.request("/api/inbox/groups")).json()) as InboxView;
  expect(seen(view.main)).toEqual([
    ["Senior Data Analyst (Northwind)", true],
    ["Data Analyst (Contoso)", false],
    ["Data Analyst (Fabrikam)", true],
  ]);
  expect(seen(view.lower)).toEqual([
    ["Junior Data Analyst (Northwind)", true],
    ["Junior Data Analyst (Contoso)", false],
    ["Junior Data Analyst (Fabrikam)", true],
  ]);
  // The list the screens before the groups read is in the same order.
  const flat = (await (await app.request("/api/inbox")).json()) as InboxEntry[];
  expect(flat.map((j) => j.title)).toEqual([...view.main, ...view.lower].map((j) => j.title));
});
