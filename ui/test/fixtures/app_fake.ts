// scripts/app.ts as a process, with the fixture's fakes for what reaches past this computer (discovery, the careers
// finder, AI programs, Task Scheduler) and a check that reads two made-up jobs from each followed company. For the verbs
// whose live work would open a site: follow, relink and check. Everything else in the command is the real one.
import { loadCompanies } from "../../server/companies.ts";
import { sourceName } from "../../server/discover/company.ts";
import type { Source } from "../../server/refresh.ts";
import { main } from "../../scripts/app.ts";
import { fakeDeps } from "../../scripts/fixture_workspace.ts";

const read = (ws: { companies: string }): Source[] => {
  const list = loadCompanies(ws.companies, "followed");
  return (list.ok ? list.companies : []).map((c) => ({
    name: sourceName(c.name),
    run: async () => ({
      kind: "ok" as const,
      postings: [1, 2].map((n) => ({ source: sourceName(c.name), url: `https://jobs.example.com/${encodeURIComponent(c.name)}/${n}`, company: c.name, title: `Data Analyst ${n}`, location: "Riyadh, Saudi Arabia" })),
    }),
  }));
};

process.exit(await main(process.argv.slice(2), fakeDeps(read)));
