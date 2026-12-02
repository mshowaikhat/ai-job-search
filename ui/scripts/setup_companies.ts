// bun scripts/setup_companies.ts [--root <dir>] [--sector <sector>] [--json] "<company>" ["<company>" ...]
//
// Finds the careers page of each company the user named, for /setup to follow. A company already followed, or in
// the suggestion seed under its name or an alias, is found at once; any other goes through the app's careers
// discovery (a web search for "<name> careers", then the links a person would follow, through the browser ladder the
// user's preferences allow). Prints one line per company: found with its link, or not found with the reason, so no
// name is ever dropped without one. --json prints the same as the `companies` answer setup_apply.ts takes. Discovery
// checks a site found by searching against the name: one that does not carry it is not found, with what it called
// itself, and one that may not be the company's says "not sure" and why in its `how`. /setup shows every link found by
// searching to the user before following it.
// --sector lists the seed companies in that sector (for turning "banks in general" into names the user confirms).
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCompanies, SECTORS, type Company } from "../server/companies.ts";
import { nameDoubt, nextStep, type Discovery } from "../server/discover/discover.ts";
import { loadPreferences } from "../server/prefs.ts";
import { discoverCompany } from "../server/run.ts";
import { nameKey } from "../server/text.ts";
import { workspace } from "../server/workspace.ts";

// `named` is the name the user typed, kept when the lists know the company by another name. `found` is what discovery
// found for a company it searched for: setup_apply.ts stores it as the app's own follow does, so a doubt about whose
// site it is shows on the Companies screen as it does for a company followed there.
export type Found = ({ name: string; careersUrl: string; how: string; found?: Discovery } | { name: string; reason: string }) & { named?: string };

// A company the lists already know, by name or alias, ignoring case, spacing and punctuation.
export function known(name: string, lists: { label: string; companies: Company[] }[]): Found | null {
  const key = nameKey(name);
  for (const { label, companies } of lists) {
    const c = companies.find((c) => [c.name, ...c.aliases].some((n) => nameKey(n) === key));
    if (c) return { name: c.name, careersUrl: c.careersUrl, how: label };
  }
  return null;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { root: { type: "string" }, sector: { type: "string" }, json: { type: "boolean", default: false } },
  });
  const ws = workspace(values.root ? resolve(values.root) : undefined);
  const seed = loadCompanies(ws.seed, "seed");
  const followed = loadCompanies(ws.companies, "followed");
  const lists = [
    { label: "already followed", companies: followed.ok ? followed.companies : [] },
    { label: "known careers page", companies: seed.ok ? seed.companies : [] },
  ];

  if (values.sector) {
    if (!(SECTORS as readonly string[]).includes(values.sector)) {
      console.error(`--sector must be one of ${SECTORS.join(", ")}`);
      process.exit(1);
    }
    const inSector = lists[1]!.companies.filter((c) => c.sector === values.sector).map((c) => c.name);
    console.log(inSector.length ? `Known ${values.sector} companies: ${inSector.join(", ")}` : `No known ${values.sector} companies.`);
    if (!positionals.length) return;
  }
  if (!positionals.length) {
    console.error('usage: bun scripts/setup_companies.ts [--sector <sector>] [--json] "<company>" ...');
    process.exit(1);
  }

  const prefs = loadPreferences(ws.prefs);
  const browser = prefs.ok ? prefs.prefs.browser : { maxRung: "headless" as const, browseExtension: false };
  const find = async (name: string): Promise<Found> => {
    const hit = known(name, lists);
    if (hit) return hit.name === name ? hit : { ...hit, named: name };
    try {
      const d = await discoverCompany({ name }, browser);
      if (d.method.kind === "none") return { name, reason: nextStep(name, d) };
      const doubt = nameDoubt(d.trail);
      const how = doubt ? `found by searching, not sure it is ${name}: the site calls itself ${doubt.join(", ")}` : "found by searching";
      return { name, careersUrl: d.method.url, how, found: d };
    } catch (err) {
      return { name, reason: `the search failed (${(err as Error).message})` };
    }
  };
  // Three at a time: each discovery opens a few pages, some in a browser.
  const results: Found[] = [];
  for (let i = 0; i < positionals.length; i += 3) results.push(...(await Promise.all(positionals.slice(i, i + 3).map(find))));

  if (values.json) {
    console.log(JSON.stringify({
      named: positionals,
      follow: results.flatMap((r) => ("careersUrl" in r ? [{ name: r.name, careersUrl: r.careersUrl, how: r.how, ...(r.named && { named: r.named }), ...(r.found && { found: r.found }) }] : [])),
      notFollowed: results.flatMap((r) => ("reason" in r ? [{ name: r.name, reason: r.reason }] : [])),
    }, null, 2));
    return;
  }
  for (const r of results) console.log("careersUrl" in r ? `found: ${r.name} (${r.how})\n  ${r.careersUrl}` : `not found: ${r.name}: ${r.reason}`);
}

if (import.meta.main) await main();
