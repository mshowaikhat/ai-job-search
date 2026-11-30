// bun scripts/suggest.ts [--roles "a,b"] [--seed <file>] [--exclude-followed] [--root <dir>] [--timeout <s>]
//
// Reads every seed company's board with the installed ats-search CLI and
// prints the companies worth following, best first, one evidence line each.
// `--root` is the repo whose .agents/skills/ats-search and profile/ are used.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCompanies, type Company, type CompanyList } from "../server/follow.ts";
import { loadPreferences } from "../server/prefs.ts";
import { DEFAULT_TIMEOUT_S, runSearch } from "../server/sources.ts";
import { suggest, type Candidate } from "../server/suggest.ts";
import { normalize } from "../server/text.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readCompanies(path: string, list: CompanyList): Company[] {
  const parsed = loadCompanies(path, list);
  if (!parsed.ok) fail(parsed.errors.join("\n"));
  return parsed.companies;
}

// One company is followed when its board URL or any of its names matches.
function isFollowed(c: Company, followed: readonly Company[]): boolean {
  const url = (u: string) => u.toLowerCase().replace(/\/+$/, "");
  const names = (x: Company) => [x.name, ...x.aliases].map(normalize);
  const mine = names(c);
  return followed.some((f) => url(f.careersUrl) === url(c.careersUrl) || names(f).some((n) => mine.includes(n)));
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      roles: { type: "string", default: "" },
      seed: { type: "string", default: join(import.meta.dir, "suggest_seed.json") },
      "exclude-followed": { type: "boolean", default: false },
      root: { type: "string", default: join(import.meta.dir, "..", "..") },
      timeout: { type: "string", default: String(DEFAULT_TIMEOUT_S) },
    },
  });
  const root = resolve(values.root);
  const cli = join(root, ".agents", "skills", "ats-search", "cli", "src", "cli.ts");
  if (!existsSync(cli)) fail(`ats-search is not installed: no ${cli}. Install the ats-search skill under .agents/skills/ first.`);
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");
  const prefs = loadPreferences(join(root, "profile", "preferences.json"));
  if (!prefs.ok) fail(`cannot use preferences:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);

  let companies = readCompanies(resolve(values.seed), "seed");
  if (values["exclude-followed"]) {
    const path = join(root, "profile", "followed_companies.json");
    const followed = existsSync(path) ? readCompanies(path, "followed") : [];
    companies = companies.filter((c) => !isFollowed(c, followed));
  }

  const checkedAt = new Date().toISOString();
  const results = await Promise.all(
    companies.map((c) => runSearch("ats-search", cli, ["-q", "", "--company", c.careersUrl, "--location", "any"], root, timeout)),
  );
  const candidates: Candidate[] = [];
  results.forEach((result, i) => {
    const c = companies[i]!;
    if (result.kind === "error") return console.error(`${c.name}: error: ${result.message}`);
    for (const w of result.warnings ?? []) console.error(`${c.name}: ! ${w}`);
    // ats-search has no first-seen date; an undated posting is first seen now.
    const postings = result.postings.map((p) => ({ title: p.title, location: p.location ?? null, remote: p.remote ?? null, postedAt: p.postedAt ?? null, firstSeen: checkedAt }));
    candidates.push({ ...c, postings, checkedAt });
  });

  const targetRoles = values.roles.split(",").map((r) => r.trim()).filter(Boolean);
  const suggestions = suggest(candidates, { targetRoles, remoteAllowed: prefs.prefs.locations.remote, now: new Date() });
  for (const s of suggestions) console.log(`${s.evidence}\n  ${s.careersUrl}`);
  const left = candidates.filter((c) => !suggestions.some((s) => s.name === c.name)).map((c) => c.name);
  const where = prefs.prefs.locations.remote ? "Saudi Arabia or remote" : "Saudi Arabia";
  if (left.length) console.log(`Not suggested, no open posting in ${where} from the last 60 days: ${left.join(", ")}`);
  if (companies.length > 0 && candidates.length === 0) process.exit(1);
}

await main();
