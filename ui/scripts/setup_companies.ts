// bun scripts/setup_companies.ts [--root <dir>] [--sector <sector>] [--json [--full-trail]] [--visible] "<company>" ["<company>" ...]
// bun scripts/setup_companies.ts [--root <dir>] --json --visible-url <url> [--doubt <name>]... "<company>"
// bun scripts/setup_companies.ts [--root <dir>] --json --url <url> "<company>"
// bun scripts/setup_companies.ts --open-captcha <url>
//
// Finds the careers page of each company the user named, for /setup to follow. A company already followed, or in
// the suggestion seed under its name or an alias, is found at once; any other goes through the app's careers
// discovery (a web search for "<name> careers", then the links a person would follow, through the browser ladder the
// user's preferences allow). Prints one line per company, so no name is ever dropped without one. --json prints the
// `companies` answer setup_apply.ts takes, with two more lists whose companies are neither followed nor skipped until
// the user has answered (setup_apply.ts refuses an answer that leaves one out):
//   follow       found, and nothing doubtful about it. `robots` says in words when the site's robots.txt asks apps to
//                stay out of the job list, or could not be read: the app then opens it in a browser only with the person's leave.
//   confirm      found by searching, but the site may not be the company's: `doubt` is what it calls itself. Followed
//                only after the user says yes.
//   captcha      the company's page exists and asks a person to pass a check (`url`). Never passed here: the person
//                opens it with `--open-captcha <url>`, passes it, and the company is searched again with `--visible`.
//   needsVisible the company's page exists and checks for a real browser in the background (`url`). Nothing to pass:
//                it opens in a window the person can see. With their yes, `--visible-url <url> "<company>"` reads
//                that same page in such a window, and never searches again from the name.
//   interest     no job list, but a form or a mailbox where a person registers interest (`tasks`: each one's link). It is
//                listed as a company, and the person does that once by hand: /setup tells them which, with the link.
//   notFollowed  not found, with the reason. A company whose site links to LinkedIn and to no job list of its own
//                (Sirar by stc, center3) also has `linkedinUrl` (its LinkedIn page) and `onlyLinkedin: true`: /setup offers
//                to follow it on LinkedIn, like a company with no careers page.
// A follow whose page also has such a door carries it as `register`.
// A follow entry carries `linkedinUrl` when the company's LinkedIn page was seen on its site; setup_apply.ts stores it.
// `--url <url> "<company>"` reads a page the /setup agent found on the company's own site in place of the one discovery
// chose, with the person's browser settings, and prints that company's answer.
// A search's trail is cut to the steps that matter (the doubt, the search, the page found); --full-trail keeps all of it.
// --sector lists the seed companies in that sector, and companies of it that are known by name only, whose careers page is
// searched for (for turning "banks in general" into names the user confirms). The sectors are the seed's and
// sector_names.json's, so a new one is a data change. `dtv` is the Dhahran Techno Valley.
// A company found with an ATS board that states its website has `site` beside its link, so the user can tell whose board it is.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cmdUrl, parseCli, urlArg } from "./args.ts";
import { loadCompanies, type Company } from "../server/companies.ts";
import { closeForPerson, openForPerson } from "../server/discover/captcha.ts";
import { captchaOf, interestOnly, interestPage, nameDoubt, needsVisibleOf, nextStep, viaDoors, type Discovery } from "../server/discover/discover.ts";
import { isInterest, type Door } from "../server/discover/doors.ts";
import { systemRunner } from "../server/fetch/ladder.ts";
import { loadPreferences } from "../server/prefs.ts";
import { BROWSER_PROFILE, discoverCompany } from "../server/run.ts";
import { nameKey, tokens } from "../server/text.ts";
import { workspace } from "../server/workspace.ts";

// Companies by sector that the seed has no careers link for (sector_names.json). Only names, so each is searched for like
// any other name the user gives. `dtv` is a grouping of companies with a centre in the Dhahran Techno Valley;
// `environmental` holds environmental, consultancy and waste firms.
export const NAME_ONLY: Record<string, string[]> = JSON.parse(readFileSync(join(import.meta.dir, "sector_names.json"), "utf8"));

// The sectors setup takes: every one a seed company names, and every one with names only.
export const setupSectors = (seed: readonly Company[]): string[] =>
  [...new Set([...seed.flatMap((c) => (c.sectorSlug ? [c.sectorSlug] : [])), ...Object.keys(NAME_ONLY)])].sort();

// What --sector prints: the seed's companies in it, then its names only. Null for a sector setup does not take.
export function sectorLines(sector: string, seed: readonly Company[]): string[] | null {
  if (!setupSectors(seed).includes(sector)) return null;
  const inSector = seed.filter((c) => c.sectorSlug === sector).map((c) => c.name);
  const byName = NAME_ONLY[sector] ?? [];
  return [
    inSector.length ? `Known ${sector} companies: ${inSector.join(", ")}` : `No known ${sector} companies.`,
    ...(byName.length ? [`Also in ${sector}, by name (their careers page is found like any name you give): ${byName.join(", ")}`] : []),
  ];
}

// `named` is the name the user typed, kept when the lists know the company by another name. `found` is what discovery
// found for a company it searched for: setup_apply.ts stores it as the app's own follow does, so a doubt about whose
// site it is shows on the Companies screen as it does for a company followed there.
export type Found = (
  | { name: string; careersUrl: string; how: string; found?: Discovery; linkedinUrl?: string }
  | { name: string; careersUrl: string; how: string; found: Discovery; doubt: string[]; linkedinUrl?: string }
  | { name: string; careersUrl: string; how: string; found: Discovery; interest: Door[]; linkedinUrl?: string }
  | { name: string; captcha: string; reason: string; doubt?: string[] }
  | { name: string; needsVisible: string; reason: string; doubt?: string[] }
  | { name: string; reason: string; linkedinUrl?: string }
) & { named?: string };

// Words a company's name may carry or leave out: "Acme Co" is "Acme Company". English puts them last; Arabic puts
// company, group and corporation first (شركة، مجموعة، مؤسسة) and holding last (القابضة).
const TRAILING = new Set(tokens("company co group corporation holding القابضة"));
const LEADING = new Set(tokens("شركة مجموعة مؤسسة"));
function core(name: string): string {
  const t = tokens(name);
  let [a, b] = [0, t.length];
  while (b - a > 1 && TRAILING.has(t[b - 1]!)) b--;
  while (b - a > 1 && LEADING.has(t[a]!)) a++;
  return t.slice(a, b).join(" ");
}

// A company the lists already know, by name or alias, ignoring case, spacing and punctuation. A name that differs only by
// such a word is known when one company of a list has it: two would be a guess.
export function known(name: string, lists: { label: string; companies: Company[] }[]): Found | null {
  const hit = (c: Company, label: string): Found => ({ name: c.name, careersUrl: c.careersUrl!, how: label, ...(c.linkedinUrl && { linkedinUrl: c.linkedinUrl }) });
  // A company followed on LinkedIn alone has no careers link to offer, so it is searched for like any other name.
  const named = (same: (n: string) => boolean) => (c: Company) => c.careersUrl !== null && [c.name, ...c.aliases].some(same);
  const key = nameKey(name);
  for (const { label, companies } of lists) {
    const c = companies.find(named((n) => nameKey(n) === key));
    if (c) return hit(c, label);
  }
  const loose = core(name);
  for (const { label, companies } of lists) {
    const all = companies.filter(named((n) => core(n) === loose));
    if (all.length === 1) return hit(all[0]!, label);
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
    return foundOf(name, await search(name), "found by searching");
  } catch (err) {
    return { name, reason: `the search failed (${(err as Error).message})` };
  }
}

// What a discovery came to for one company. A page behind a captcha, or one that checks for a real browser, is its own
// outcome with its address, never "no page"; a site the name may not match is `doubt`.
function foundOf(name: string, d: Discovery, how: string, doubt: string[] | null = nameDoubt(d.trail)): Found {
  const captcha = captchaOf(d);
  if (captcha) return { name, captcha, reason: "its careers page is behind a captcha", ...(doubt && { doubt }) };
  const needsVisible = needsVisibleOf(d);
  if (needsVisible) return { name, needsVisible, reason: "its careers page checks for a real browser", ...(doubt && { doubt }) };
  // The company's LinkedIn page, when its site links to it.
  const li = d.linkedin ? { linkedinUrl: d.linkedin } : {};
  if (d.method.kind === "none") {
    // No main list, but a door (doors.ts): jobs behind an internship door are followed, and a site with only a form
    // or a mailbox is a company to list with a task for the person.
    const page = viaDoors(d) ? interestPage(d) : null;
    if (!page) return { name, reason: nextStep(name, d), ...li };
    const only = interestOnly(d);
    const via = only ? "no job list, only a way to register interest" : "no main job list; its jobs are behind its internship or programme page";
    if (doubt) return { name, careersUrl: page, how: `found by searching, not sure it is ${name}: the site calls itself ${doubt.join(", ")}; ${via}`, found: withDoubt(d, doubt), doubt, ...li };
    return only
      ? { name, careersUrl: page, how: `found by searching; ${via}`, found: d, interest: d.doors!.filter(isInterest), ...li }
      : { name, careersUrl: page, how: `found by searching; ${via}`, found: d, ...li };
  }
  const stated = d.site ? `; the board states its website: ${d.site}` : "";
  if (doubt) return { name, careersUrl: d.method.url, how: `found by searching, not sure it is ${name}: the site calls itself ${doubt.join(", ")}${stated}`, found: withDoubt(d, doubt), doubt, ...li };
  return { name, careersUrl: d.method.url, how: `${how}${stated}`, found: d, ...li };
}

// The doubt leads the trail, as discovery by name leaves it (discover.ts), so the Companies screen can show it.
const withDoubt = (d: Discovery, doubt: string[]): Discovery =>
  nameDoubt(d.trail) ? d : { ...d, trail: [{ url: d.method.kind === "none" ? "" : d.method.url, depth: 0, result: "name_unsure", names: doubt }, ...d.trail] };

// One page read for one company, and discovery goes on from there: the page that was flagged, again in the window the
// person allowed (`--visible-url`), or a page the /setup agent found on the company's own site (`--url`). It never
// searches again from the name, which can end on another company's site (stc Channels came back as its parent group).
// `doubt` carries over what the first find was unsure of.
const FLAGGED = "read in a window you can see, from the page that was flagged";
export const CHECKED = "read from the page found on the company's own site";
export async function readPage(name: string, url: string, doubt: string[], read: (url: string) => Promise<Discovery>, how = FLAGGED): Promise<Found> {
  try {
    return foundOf(name, await read(url), how, doubt.length ? doubt : null);
  } catch (err) {
    return { name, reason: `reading ${url} failed (${(err as Error).message})` };
  }
}

// What the person does about a captcha: open the page, pass it, read that page again. Printed with the entry so a caller needs
// no wording of its own for the commands.
// Ready to run from the repo root as /setup does: through the wrapper that finds Bun (setup.md), never plain bun.
const OPEN = "./ui/scripts/bunrun.cmd scripts/setup_companies.ts --open-captcha";
// The retry, for a captcha the person passed and for a page that only checks for a real browser: the page that was
// flagged is read again in the visible window, and never found again from the name. (`--visible "<name>"` still works
// for a caller that has it, and searches from the name; nothing in setup.md uses it.)
const READ_VISIBLE = "./ui/scripts/bunrun.cmd scripts/setup_companies.ts --json --visible-url";
// `url` is how a URL is written in a printed command: quoted, or as `@file` when cmd.exe would split it (args.ts).
type UrlArg = (url: string) => string;
const quoted: UrlArg = (url) => `"${url}"`;
const retryFor = (name: string, url: string, doubt: string[] = [], arg: UrlArg = quoted) =>
  `${READ_VISIBLE} ${arg(url)}${doubt.map((d) => ` --doubt "${d}"`).join("")} "${name}"`;

// The trail without its page-by-page detail: the search, the doubt, a captcha or background check, and the page that
// ended the search.
export function compactTrail(d: Discovery): Discovery {
  const last = d.trail.length - 1;
  const trail = d.trail.filter((s, i) => i === last || s.result === "search" || s.result.startsWith("name_") || s.result === "captcha" || s.result === "needs_visible");
  return trail.length === d.trail.length ? d : { ...d, trail };
}

// What a robots.txt answer means for the person, in the app's words (Settings, "Pages closed to apps"; Companies, "Read anyway").
export const ROBOTS_SAYS: Record<NonNullable<Discovery["robots"]>, string> = {
  disallowed: "its site asks apps to stay out of this page: the app opens it in a browser only if you allow that, with \"Pages closed to apps\" in Settings or \"Read anyway\" on its row in Companies",
  unconfirmed: "its site's robots.txt could not be read: the app does not open this page in a browser until it can, and asks again at the next check",
};

export function answerOf(named: string[], results: Found[], fullTrail = false, arg: UrlArg = quoted) {
  const shown = (d: Discovery) => (fullTrail ? d : compactTrail(d));
  const base = (r: Extract<Found, { careersUrl: string }>) => ({
    name: r.name, careersUrl: r.careersUrl, how: r.how, ...(r.found?.site && { site: r.found.site }), ...(r.named && { named: r.named }),
    ...("linkedinUrl" in r && r.linkedinUrl && { linkedinUrl: r.linkedinUrl }), ...(r.found?.robots && { robots: ROBOTS_SAYS[r.found.robots] }),
  });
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
            open: `${OPEN} ${arg(r.captcha)}`, retry: retryFor(r.name, r.captcha, r.doubt, arg) }]
        : []),
    needsVisible: results.flatMap((r) =>
      "needsVisible" in r
        ? [{ name: r.name, url: r.needsVisible, reason: r.reason, ...(r.doubt && { doubt: r.doubt }), ...(r.named && { named: r.named }),
            retry: retryFor(r.name, r.needsVisible, r.doubt, arg) }]
        : []),
    notFollowed: results.flatMap((r) =>
      "reason" in r && !("captcha" in r) && !("needsVisible" in r) ? [{ name: r.name, reason: r.reason, ...(r.linkedinUrl && { linkedinUrl: r.linkedinUrl, onlyLinkedin: true as const }) }] : []),
  };
}

// What one company came to, in the words of the plain output and the progress line.
const outcomeOf = (r: Found) =>
  "captcha" in r ? "captcha" : "needsVisible" in r ? "needs a window you can see" : "interest" in r ? "register interest by hand"
    : "careersUrl" in r ? ("doubt" in r ? "not sure" : "found") : "not found";

const USAGE = `usage:
  bun scripts/setup_companies.ts [--root <dir>] [--sector <sector>] [--json [--full-trail]] [--visible] "<company>" ["<company>" ...]
  bun scripts/setup_companies.ts [--root <dir>] --json --visible-url <url> [--doubt <name>]... "<company>"
  bun scripts/setup_companies.ts [--root <dir>] --json --url <url> "<company>"
  bun scripts/setup_companies.ts --open-captcha <url>

Finds the careers page of each company named. A <url> may be @<file>, a file holding the URL (for a URL with an &).
Prints a line per company on stderr as each one is done, and the result on stdout.`;

async function main(): Promise<void> {
  const { values, positionals } = parseCli(USAGE, {
    allowPositionals: true,
    options: {
      root: { type: "string" },
      sector: { type: "string" },
      json: { type: "boolean", default: false },
      "full-trail": { type: "boolean", default: false },
      visible: { type: "boolean", default: false },
      "visible-url": { type: "string" },
      url: { type: "string" },
      doubt: { type: "string", multiple: true },
      "open-captcha": { type: "string" },
    },
  });

  if (values["open-captcha"]) {
    const url = urlArg(values["open-captcha"]);
    if (!url) {
      console.error("--open-captcha needs the page's http(s) address, or @<file> holding it");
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
    const lines = sectorLines(values.sector, lists[1]!.companies);
    if (!lines) {
      console.error(`--sector must be one of ${setupSectors(lists[1]!.companies).join(", ")}`);
      process.exit(1);
    }
    for (const line of lines) console.log(line);
    if (!positionals.length) return;
  }
  if (!positionals.length) {
    console.error(USAGE);
    process.exit(1);
  }

  const prefs = loadPreferences(ws.prefs);
  const browser = prefs.ok ? prefs.prefs.browser : { maxRung: "headless" as const, browseExtension: false, readDespiteRobots: false };
  // The retry after a person passed a check: its window is closed first (one browser to a profile), and every page is
  // read in the visible rung, the only one that has the pass.
  // A retry of a page that was flagged also starts with the window closed: it may be the one a person just passed a check in.
  if (values.visible || values["visible-url"]) await closeForPerson(systemRunner);
  const search = (name: string) => discoverCompany({ name }, values.visible ? { ...browser, maxRung: "visible" } : browser, values.visible ? "visible" : undefined, prefs.ok ? prefs.prefs : undefined);
  // Three at a time: each discovery opens a few pages, some in a browser. Pages that need one browser profile or one
  // host are read one at a time by the ladder, so this never opens two windows at once.
  const results: Found[] = [];
  // A search of many companies takes minutes: each one is reported on stderr as it ends, so stdout stays the answer.
  let ended = 0;
  const report = (r: Found) => {
    console.error(`[${++ended}/${positionals.length}] ${r.name}: ${outcomeOf(r)}`);
    return r;
  };
  if (values["visible-url"] !== undefined) {
    const flagged = urlArg(values["visible-url"]);
    if (!flagged || positionals.length !== 1) {
      console.error("--visible-url needs the flagged page's http(s) address (or @<file> holding it) and the one company it belongs to");
      process.exit(1);
    }
    results.push(report(await readPage(positionals[0]!, flagged, values.doubt ?? [], (url) => discoverCompany({ url }, { ...browser, maxRung: "visible" }, "visible"))));
  } else if (values.url !== undefined) {
    const page = urlArg(values.url);
    if (!page || positionals.length !== 1) {
      console.error("--url needs the page's http(s) address (or @<file> holding it) and the one company it belongs to");
      process.exit(1);
    }
    results.push(report(await readPage(positionals[0]!, page, [], (url) => discoverCompany({ url }, browser, undefined, prefs.ok ? prefs.prefs : undefined), CHECKED)));
  } else {
    for (let i = 0; i < positionals.length; i += 3) results.push(...(await Promise.all(positionals.slice(i, i + 3).map(async (n) => report(await findCompany(n, lists, search))))));
  }

  const answer = answerOf(positionals, results, values["full-trail"], (url) => cmdUrl(url, join(dirname(ws.prefs), "urls")));
  if (values.json) {
    console.log(JSON.stringify(answer, null, 2));
    return;
  }
  for (const r of results) {
    const said = outcomeOf(r);
    if ("captcha" in r) console.log(`${said}: ${r.name}: ${r.reason}\n  ${r.captcha}`);
    else if ("needsVisible" in r) console.log(`${said}: ${r.name}: ${r.reason}\n  ${r.needsVisible}`);
    else if ("interest" in r) console.log(`${said}: ${r.name} (${r.how})\n  ${r.interest.map((d) => d.url).join("\n  ")}`);
    else if ("careersUrl" in r) {
      const tasks = ("found" in r && r.found ? r.found.doors ?? [] : []).filter(isInterest);
      const robots = "found" in r && r.found?.robots ? `\n  ${ROBOTS_SAYS[r.found.robots]}` : "";
      console.log(`${said}: ${r.name} (${r.how})\n  ${r.careersUrl}${robots}${tasks.length ? `\n  also register interest by hand: ${tasks.map((d) => d.url).join(", ")}` : ""}`);
    }
    else console.log(`${said}: ${r.name}: ${r.reason}${r.linkedinUrl ? `\n  only on LinkedIn: ${r.linkedinUrl}` : ""}`);
  }
}

if (import.meta.main) await main();
