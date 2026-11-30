// bun run follow --url <careers link> [--name <company>] [--root <dir>]
//
// Adds one company to profile/followed_companies.json, the list the refresh
// reads; a company already there (same link, or same name or alias) is left as
// it is. The first refresh finds how to read its careers page. /setup runs it
// for each suggestion the user picks.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { followCompany } from "../server/companies.ts";
import { workspace } from "../server/workspace.ts";

const { values } = parseArgs({ options: { url: { type: "string" }, name: { type: "string" }, root: { type: "string" } } });
if (!values.url) {
  console.error("usage: bun run follow --url <careers link> [--name <company>] [--root <dir>]");
  process.exit(1);
}
const ws = workspace(values.root ? resolve(values.root) : undefined);
const result = followCompany(ws.companies, { name: values.name, careersUrl: values.url });
if (!result.ok) {
  console.error(result.errors.join("\n"));
  process.exit(1);
}
console.log(`${result.added ? "following" : "already following"} ${result.company.name}: ${result.company.careersUrl}`);
