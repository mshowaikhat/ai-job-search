// bun scripts/setup_companies.ts [--root <dir>] [--sector <sector>] [--json [--full-trail]] [--visible] "<company>" ["<company>" ...]
// bun scripts/setup_companies.ts --open-captcha <url>
//
// Finds the careers page of each company the user named, for /setup to follow. A company already followed, or in
// the suggestion seed under its name or an alias, is found at once; any other goes through the app's careers
// discovery (a web search for "<name> careers", then the links a person would follow, through the browser ladder the
// user's preferences allow). Prints one line per company, so no name is ever dropped without one. --json prints the
// `companies` answer setup_apply.ts takes, with two more lists whose companies are neither followed nor skipped until
// the user has answered (setup_apply.ts refuses an answer that leaves one out):
//   follow       found, and nothing doubtful about it.
//   confirm      found by searching, but the site may not be the company's: `doubt` is what it calls itself. Followed
//                only after the user says yes.
//   captcha      the company's page exists and asks a person to pass a check (`url`). Never passed here: the person
//                opens it with `--open-captcha <url>`, passes it, and the company is searched again with `--visible`.
//   interest     no job list, but a form or a mailbox where a person registers interest (`tasks`: each one's link). It is
//                listed as a company, and the person does that once by hand: /setup tells them which, with the link.
//   notFollowed  not found, with the reason.
// A follow whose page also has such a door carries it as `register`.
// A search's trail is cut to the steps that matter (the doubt, the search, the page found); --full-trail keeps all of it.
// --sector lists the seed companies in that sector (for turning "banks in general" into names the user confirms).
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCompanies, SECTORS, type Company } from "../server/companies.ts";
import { closeForPerson, openForPerson } from "../server/discover/captcha.ts";
import { captchaOf, interestOnly, interestPage, nameDoubt, nextStep, viaDoors, type Discovery } from "../server/discover/discover.ts";
import { isInterest, type Door } from "../server/discover/doors.ts";
import { systemRunner } from "../server/fetch/ladder.ts";
import { loadPreferences } from "../server/prefs.ts";
import { BROWSER_PROFILE, discoverCompany } from "../server/run.ts";
import { nameKey } from "../server/text.ts";
import { workspace } from "../server/workspace.ts";

// `named` is the name the user typed, kept when the lists know the company by another name. `found` is what discovery
// found for a company it searched for: setup_apply.ts stores it as the app's own follow does, so a doubt about whose
// site it is shows on the Companies screen as it does for a company followed there.
export type Found = (
  | { name: string; careersUrl: string; how: string; found?: Discovery }
  | { name: string; careersUrl: string; how: string; found: Discovery; doubt: string[] }
  | { name: string; careersUrl: string; how: string; found: Discovery; interest: Door[] }
  | { name: string; captcha: string; reason: string; doubt?: string[] }
  | { name: string; reason: string }
) & { named?: string };

// A company the lists already know, by name or alias, ignoring case, spacing and punctuation.
export function known(name: string, lists: { label: string; companies: Company[] }[]): Found | null {
  const key = nameKey(name);
  for (const { label, companies } of lists) {
    const c = companies.find((c) => [c.name, ...c.aliases].some((n) => nameKey(n) === key));
    if (c) return { name: c.name, careersUrl: c.careersUrl, how: label };
  }
  return null;
}

type Lists = { label: string; companies: Company[] }[];

// One company: known at once, or searched for. A site that may not be the company's is `doubt`, and a page behind a
// captcha is `captcha`; neither is ever a plain find.
export async function findCompany(name: string, lists: Lists, search: (name: string) => Promise<Discovery>): Promise<Found> {
  const hit = known(name, lists);
  if (hit) return hit.name === name ? hit : { ...hit, named: name };
  try {
    const d = await search(name);
    const doubt = nameDoubt(d.trail);
    const captcha = captchaOf(d);
    if (captcha) return { name, captcha, reason: "its careers page is behind a captcha", ...(doubt && { doubt }) };
    if (d.method.kind === "none") {
      // No main list, but a door (doors.ts): jobs behind an internship door are followed, and a site with only a form
      // or a mailbox is a company to list with a task for the person.
      const page = viaDoors(d) ? interestPage(d) : null;
      if (!page) return { name, reason: nextStep(name, d) };
      const only = interestOnly(d);
      const how = only ? "no job list, only a way to register interest" : "no main job list; its jobs are behind its internship or programme page";
      if (doubt) return { name, careersUrl: page, how: `found by searching, not sure it is ${name}: the site calls itself ${doubt.join(", ")}; ${how}`, found: d, doubt };
      return only ? { name, careersUrl: page, how: `found by searching; ${how}`, found: d, interest: d.doors!.filter(isInterest) } : { name, careersUrl: page, how: `found by searching; ${how}`, found: d };
    }
    if (doubt) return { name, careersUrl: d.method.url, how: `found by searching, not sure it is ${name}: the site calls itself ${doubt.join(", ")}`, found: d, doubt };
    return { name, careersUrl: d.method.url, how: "found by searching", found: d };
  } catch (err) {
    return { name, reason: `the search failed (${(err as Error).message})` };
  }
}

// What the person does about a captcha: open the page, pass it, search again. Printed with the entry so a caller needs
// no wording of its own for the commands.
// Ready to run from the repo root as /setup does: through the wrapper that finds Bun (setup.md), never plain bun.
const OPEN = "./ui/scripts/bunrun.cmd scripts/setup_companies.ts --open-captcha";
const RETRY = "./ui/scripts/bunrun.cmd scripts/setup_companies.ts --json --visible";

// The trail without its page-by-page detail: the search, the doubt, a captcha, and the page that ended the search.
export function compactTrail(d: Discovery): Discovery {
  const last = d.trail.length - 1;
  const trail = d.trail.filter((s, i) => i === last || s.result === "search" || s.result.startsWith("name_") || s.result === "captcha");
  return trail.length === d.trail.length ? d : { ...d, trail };
}

export function answerOf(named: string[], results: Found[], fullTrail = false) {
  const shown = (d: Discovery) => (fullTrail ? d : compactTrail(d));
  const base = (r: Found & { careersUrl: string; how: string }) => ({ name: r.name, careersUrl: r.careersUrl, how: r.how, ...(r.named && { named: r.named }) });
  // The forms and mailboxes of a found site, for the person to do once by hand.
  const register = (d: Discovery | undefined) => {
    const tasks = (d?.doors ?? []).filter(isInterest).map(({ url, how, label }) => ({ url, how, label }));
    return tasks.length ? { register: tasks } : {};
  };
  return {
    named,
    follow: results.flatMap((r) => ("careersUrl" in r && !("doubt" in r) && !("interest" in r) ? [{ ...base(r), ...(r.found && { found: shown(r.found) }), ...register(r.found) }] : [])),
    interest: results.flatMap((r) => ("interest" in r ? [{ ...base(r), tasks: r.interest.map(({ url, how, label }) => ({ url, how, label })), found: shown(r.found) }] : [])),
    confirm: results.flatMap((r) => ("careersUrl" in r && "doubt" in r ? [{ ...base(r), doubt: r.doubt, found: shown(r.found), ...register(r.found) }] : [])),
    captcha: results.flatMap((r) =>
      "captcha" in r
        ? [{ name: r.name, url: r.captcha, reason: r.reason, ...(r.doubt && { doubt: r.doubt }), ...(r.named && { named: r.named }),
            open: `${OPEN} "${r.captcha}"`, retry: `${RETRY} "${r.name}"` }]
        : []),
    notFollowed: results.flatMap((r) => ("reason" in r && !("captcha" in r) ? [{ name: r.name, reason: r.reason }] : [])),
  };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: "string" },
      sector: { type: "string" },
      json: { type: "boolean", default: false },
      "full-trail": { type: "boolean", default: false },
      visible: { type: "boolean", default: false },
      "open-captcha": { type: "string" },
    },
  });

  if (values["open-captcha"]) {
    const url = values["open-captcha"];
    if (!URL.canParse(url) || !/^https?:/.test(url)) {
      console.error("--open-captcha needs the page's http(s) address");
      process.exit(1);
    }
    const opened = await openForPerson(url, BROWSER_PROFILE, systemRunner);
    if (!opened.ok) {
      console.error(`could not open a browser window: ${opened.message}`);
      process.exit(1);
    }
    console.log(`Opened ${url} in a browser window. Pass the check there yourself, leave the window open, and say when you are done.`);
    return;
  }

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
    console.error('usage: bun scripts/setup_companies.ts [--sector <sector>] [--json [--full-trail]] [--visible] "<company>" ...');
    process.exit(1);
  }

  const prefs = loadPreferences(ws.prefs);
  const browser = prefs.ok ? prefs.prefs.browser : { maxRung: "headless" as const, browseExtension: false, readDespiteRobots: false };
  // The retry after a person passed a check: its window is closed first (one browser to a profile), and every page is
  // read in the visible rung, the only one that has the pass.
  if (values.visible) await closeForPerson(systemRunner);
  const search = (name: string) => discoverCompany({ name }, values.visible ? { ...browser, maxRung: "visible" } : browser, values.visible ? "visible" : undefined, prefs.ok ? prefs.prefs : undefined);
  // Three at a time: each discovery opens a few pages, some in a browser. Pages that need one browser profile or one
  // host are read one at a time by the ladder, so this never opens two windows at once.
  const results: Found[] = [];
  for (let i = 0; i < positionals.length; i += 3) results.push(...(await Promise.all(positionals.slice(i, i + 3).map((n) => findCompany(n, lists, search)))));

  const answer = answerOf(positionals, results, values["full-trail"]);
  if (values.json) {
    console.log(JSON.stringify(answer, null, 2));
    return;
  }
  for (const r of results) {
    if ("captcha" in r) console.log(`captcha: ${r.name}: ${r.reason}\n  ${r.captcha}`);
    else if ("interest" in r) console.log(`register interest by hand: ${r.name} (${r.how})\n  ${r.interest.map((d) => d.url).join("\n  ")}`);
    else if ("careersUrl" in r) {
      const tasks = ("found" in r && r.found ? r.found.doors ?? [] : []).filter(isInterest);
      console.log(`${"doubt" in r ? "not sure" : "found"}: ${r.name} (${r.how})\n  ${r.careersUrl}${tasks.length ? `\n  also register interest by hand: ${tasks.map((d) => d.url).join(", ")}` : ""}`);
    }
    else console.log(`not found: ${r.name}: ${r.reason}`);
  }
}

if (import.meta.main) await main();
