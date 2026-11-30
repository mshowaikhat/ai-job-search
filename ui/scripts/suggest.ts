// bun scripts/suggest.ts [--roles "a,b"] [--seed <file>] [--exclude-followed] [--root <dir>] [--db <file>] [--top <n>] [--timeout <s>]
//
// Prints the companies worth following, best first, one evidence line each.
// Candidates come from three places:
// - every seed company's board, read with the installed ats-search CLI;
// - every company with a job in the jobs DB, from any source;
// - when LinkedIn is on in preferences, every company in LinkedIn's results
//   for the Saudi locations searched.
// A company known from the seed or follow list shows its board; any other
// shows none. `--root` is the repo whose .agents/skills and profile/ are used.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCompanies, type Company, type CompanyList } from "../server/companies.ts";
import { companyJobs, open } from "../server/db/index.ts";
import { certainKey } from "../server/dedup.ts";
import { LINKEDIN, linkedinSource } from "../server/linkedin.ts";
import { loadPreferences } from "../server/prefs.ts";
import { DEFAULT_TIMEOUT_S, runSearch } from "../server/sources.ts";
import { MAX_AGE_DAYS, seenCandidates, suggest, type Candidate, type SeenPosting } from "../server/suggest.ts";
import { nameKey } from "../server/text.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function companies(path: string, list: CompanyList): Company[] {
  const loaded = loadCompanies(path, list);
  if (!loaded.ok) fail(loaded.errors.join("\n"));
  return loaded.companies;
}

// One company is followed when its board URL or any of its names matches.
function isFollowed(c: Pick<Candidate, "name" | "aliases" | "careersUrl">, followed: readonly Company[]): boolean {
  const url = (u: string) => u.toLowerCase().replace(/\/+$/, "");
  const mine = [c.name, ...c.aliases].map(nameKey);
  return followed.some(
    (f) => (c.careersUrl !== null && url(f.careersUrl) === url(c.careersUrl)) || [f.name, ...f.aliases].some((n) => mine.includes(nameKey(n))),
  );
}

async function readBoards(cli: string, seed: readonly Company[], root: string, timeout: number, checkedAt: string): Promise<Candidate[]> {
  const results = await Promise.all(
    seed.map((c) => runSearch("ats-search", cli, ["-q", "", "--company", c.careersUrl, "--location", "any"], root, timeout)),
  );
  const boards: Candidate[] = [];
  results.forEach((result, i) => {
    const c = seed[i]!;
    if (result.kind === "error") return console.error(`${c.name}: error: ${result.message}`);
    for (const w of result.warnings ?? []) console.error(`${c.name}: ! ${w}`);
    // ats-search has no first-seen date; an undated posting is first seen now.
    const postings = result.postings.map((p) => ({ title: p.title, location: p.location ?? null, remote: p.remote ?? null, postedAt: p.postedAt ?? null, firstSeen: checkedAt }));
    boards.push({ ...c, postings, checkedAt });
  });
  return boards;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      roles: { type: "string", default: "" },
      seed: { type: "string", default: join(import.meta.dir, "suggest_seed.json") },
      "exclude-followed": { type: "boolean", default: false },
      root: { type: "string", default: join(import.meta.dir, "..", "..") },
      db: { type: "string" },
      top: { type: "string", default: "20" },
      timeout: { type: "string", default: String(DEFAULT_TIMEOUT_S) },
    },
  });
  const root = resolve(values.root);
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");
  const prefs = loadPreferences(join(root, "profile", "preferences.json"));
  if (!prefs.ok) fail(`cannot use preferences:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);
  const followed = companies(join(root, "profile", "followed_companies.json"), "followed");
  const seed = companies(resolve(values.seed), "seed");
  const checkedAt = new Date().toISOString();

  const ats = join(root, ".agents", "skills", "ats-search", "cli", "src", "cli.ts");
  const toRead = values["exclude-followed"] ? seed.filter((c) => !isFollowed(c, followed)) : seed;
  let boards: Candidate[] = [];
  if (existsSync(ats)) boards = await readBoards(ats, toRead, root, timeout, checkedAt);
  else console.error(`ats-search is not installed (no ${ats}): seed companies are judged only by what LinkedIn and the jobs DB saw.`);

  const seen: SeenPosting[] = [];
  const dbPath = resolve(values.db ?? join(root, "profile", "jobs.db"));
  if (existsSync(dbPath)) {
    const store = open(dbPath, root);
    seen.push(...companyJobs(store));
    store.db.close();
  }
  const linkedin = prefs.prefs.linkedin;
  if (linkedin.enabled) {
    const cli = join(root, ".agents", "skills", LINKEDIN, "cli", "src", "cli.ts");
    if (!existsSync(cli)) fail(`LinkedIn is on in preferences but ${LINKEDIN} is not installed: no ${cli}.`);
    // Location searches only: followed companies are not suggestions.
    const result = await linkedinSource(cli, root, timeout, { ...linkedin, followedCompanies: false }, []).run({ days: MAX_AGE_DAYS });
    if (result.kind === "error") console.error(`${LINKEDIN}: error: ${result.message}`);
    else {
      for (const w of result.warnings ?? []) console.error(`${LINKEDIN}: ! ${w}`);
      for (const p of result.postings) {
        if (!p.company) continue;
        const key = p.vendorKey ?? certainKey(p);
        seen.push({ key, company: p.company, title: p.title, location: p.location ?? null, remote: p.remote ?? null, postedAt: p.postedAt ?? null, firstSeen: checkedAt, seenAt: checkedAt });
      }
    }
  }

  let candidates = [...boards, ...seenCandidates(seen, [...seed, ...followed], boards)];
  if (values["exclude-followed"]) candidates = candidates.filter((c) => !isFollowed(c, followed));

  const targetRoles = values.roles.split(",").map((r) => r.trim()).filter(Boolean);
  const suggestions = suggest(candidates, { targetRoles, remoteAllowed: prefs.prefs.locations.remote, now: new Date() });
  const top = Number(values.top);
  if (!(Number.isInteger(top) && top > 0)) fail("--top must be a whole number above 0");
  for (const s of suggestions.slice(0, top)) console.log(`${s.evidence}\n  ${s.careersUrl ?? "no job board known yet"}`);
  if (suggestions.length > top) console.log(`${suggestions.length - top} more companies qualify; --top ${suggestions.length} lists them all.`);
  const left = boards.filter((c) => !suggestions.some((s) => s.name === c.name)).map((c) => c.name);
  const where = prefs.prefs.locations.remote ? "Saudi Arabia or remote" : "Saudi Arabia";
  if (left.length) console.log(`Not suggested, no open posting in ${where} from the last ${MAX_AGE_DAYS} days: ${left.join(", ")}`);
  if (candidates.length === 0) fail("No company to judge: every board read failed and neither the jobs DB nor LinkedIn had any.");
}

await main();
