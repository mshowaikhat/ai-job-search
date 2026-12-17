// A followed company with no LinkedIn page stored gets the one its own site links, after a check
// (linkedin_page.ts fillLinkedInPages). Every page here is invented; nothing reaches a site.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCompanies, type Company } from "../server/companies.ts";
import { open } from "../server/db/index.ts";
import { digestHtml } from "../server/discover/careers_digest.ts";
import type { Web } from "../server/discover/careers_check.ts";
import { describeFill, fillLinkedInPages, RETRY_DAYS } from "../server/discover/linkedin_page.ts";

const CAREERS = "https://www.falconledger.sa/careers";
const HOME = "https://www.falconledger.sa/";
const OWN = "https://www.linkedin.com/company/falconledger";
const page = (body: string) => `<html><head><title>Falcon Ledger</title></head><body><p>${"We build payments for the Kingdom. ".repeat(5)}</p>${body}</body></html>`;
const footer = (href: string) => page(`<footer><a href="${href}">LinkedIn</a></footer>`);

// A web of invented pages by address; robots.txt turns some away, as the finder's web reports it. It counts what was opened.
function fakeWeb(pages: Record<string, string>, disallowed: readonly string[] = []) {
  const opened: string[] = [];
  const web: Pick<Web, "page"> = {
    async page(url) {
      opened.push(url);
      const host = new URL(url).host;
      if (disallowed.includes(url)) return { url, final: url, host, status: "robots disallowed" };
      const html = pages[url];
      if (html === undefined) return { url, final: url, host, status: "http 404" };
      return { url, status: "200", rung: "plain", reader: null, ...digestHtml(html, url) };
    },
  };
  return { web, opened };
}

function followList(entries: object[]) {
  const path = join(mkdtempSync(join(tmpdir(), "linkedin-fill-")), "followed_companies.json");
  writeFileSync(path, JSON.stringify(entries, null, 2));
  const companies = (): Company[] => {
    const list = loadCompanies(path, "followed");
    if (!list.ok) throw new Error(list.errors.join("\n"));
    return list.companies;
  };
  const entry = (name: string) => (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[]).find((e) => e.name === name);
  return { path, companies, entry };
}

const FALCON = { name: "Falcon Ledger", careers_url: CAREERS };

describe("filling a followed company's missing LinkedIn page from its own site", () => {
  test("a page its careers page links is stored, and the check's line names it", async () => {
    const list = followList([FALCON]);
    const { web, opened } = fakeWeb({ [CAREERS]: footer(`${OWN}/jobs/`) });
    const fill = await fillLinkedInPages(open(":memory:"), list.path, list.companies(), web);
    expect(fill.filled).toEqual([{ name: "Falcon Ledger", url: OWN }]);
    expect(list.entry("Falcon Ledger")).toMatchObject({ linkedin_url: OWN });
    // The careers page linked it, so the home was not opened.
    expect(opened).toEqual([CAREERS]);
    expect(describeFill(fill)).toBe(`1 filled (Falcon Ledger: ${OWN}), 1 looked at, 0 left, 1 pages read`);
  });

  test("the site's home is read when the careers page links none, and another company's page is left out", async () => {
    const list = followList([FALCON]);
    const { web, opened } = fakeWeb({ [CAREERS]: footer("https://www.linkedin.com/company/parent-holding"), [HOME]: footer(OWN) });
    const fill = await fillLinkedInPages(open(":memory:"), list.path, list.companies(), web);
    expect(opened).toEqual([CAREERS, HOME]);
    expect(fill.filled).toEqual([{ name: "Falcon Ledger", url: OWN }]);
  });

  test("a look that found nothing is not made again at the next check, but is once its careers link changes or its days pass", async () => {
    const store = open(":memory:");
    const list = followList([FALCON]);
    const { web, opened } = fakeWeb({ [CAREERS]: page("<p>No social links here.</p>"), [HOME]: page("") });
    const now = new Date("2026-12-01T08:00:00Z");
    expect((await fillLinkedInPages(store, list.path, list.companies(), web, { now })).filled).toEqual([]);
    expect(opened).toEqual([CAREERS, HOME]);

    const next = await fillLinkedInPages(store, list.path, list.companies(), web, { now: new Date("2026-12-02T08:00:00Z") });
    expect(next).toMatchObject({ looked: 0, left: 0, pages: 0 });
    expect(opened).toHaveLength(2);

    const later = new Date(now.getTime() + RETRY_DAYS.none * 86_400_000);
    expect((await fillLinkedInPages(store, list.path, list.companies(), web, { now: later })).looked).toBe(1);

    const moved = [{ ...list.companies()[0]!, careersUrl: "https://www.falconledger.sa/en/jobs" }];
    expect((await fillLinkedInPages(store, list.path, moved, web, { now: later })).looked).toBe(1);
  });

  test("a site whose robots.txt turns the app away is not read, and that look waits its days too", async () => {
    const store = open(":memory:");
    const list = followList([FALCON]);
    const { web } = fakeWeb({}, [CAREERS, HOME]);
    const now = new Date("2026-12-01T08:00:00Z");
    expect(await fillLinkedInPages(store, list.path, list.companies(), web, { now })).toMatchObject({ filled: [], looked: 1, pages: 0 });
    expect((await fillLinkedInPages(store, list.path, list.companies(), web, { now: new Date(now.getTime() + 86_400_000) })).looked).toBe(0);
    expect((await fillLinkedInPages(store, list.path, list.companies(), web, { now: new Date(now.getTime() + RETRY_DAYS.unread * 86_400_000) })).looked).toBe(1);
  });

  test("a stored page is left alone: never read for, and never replaced by a page found while the list was stale", async () => {
    const stored = "https://www.linkedin.com/company/falcon-ledger-sa";
    const list = followList([{ ...FALCON, linkedin_url: stored }, { name: "Off Co", careers_url: "https://off.example.sa/careers", linkedin: false }]);
    const { web, opened } = fakeWeb({ [CAREERS]: footer(OWN) });
    expect(await fillLinkedInPages(open(":memory:"), list.path, list.companies(), web)).toMatchObject({ filled: [], looked: 0 });
    expect(opened).toEqual([]);

    // The list read before the person stored a page: the look finds one, and the stored page stays.
    const stale = [{ ...list.companies()[0]!, linkedinUrl: undefined }];
    expect((await fillLinkedInPages(open(":memory:"), list.path, stale, web)).filled).toEqual([]);
    expect(list.entry("Falcon Ledger")).toMatchObject({ linkedin_url: stored });
  });

  test("a check looks at a few companies, those never looked at first, and says how many are left", async () => {
    const names = ["Alpha Pay", "Beta Pay", "Gamma Pay"];
    const list = followList(names.map((name) => ({ name, careers_url: `https://${name.split(" ")[0]!.toLowerCase()}.example.sa/careers` })));
    const { web, opened } = fakeWeb({});
    const store = open(":memory:");
    const now = new Date("2026-12-01T08:00:00Z");
    expect(await fillLinkedInPages(store, list.path, list.companies(), web, { limit: 2, now })).toMatchObject({ looked: 2, left: 1 });
    // A week on, the first two are due again, and the one never looked at goes before them.
    const later = new Date(now.getTime() + RETRY_DAYS.unread * 86_400_000);
    expect(await fillLinkedInPages(store, list.path, list.companies(), web, { limit: 1, now: later })).toMatchObject({ looked: 1, left: 2 });
    expect(opened.filter((u) => u.endsWith("/careers"))).toEqual(["https://alpha.example.sa/careers", "https://beta.example.sa/careers", "https://gamma.example.sa/careers"]);
  });
});
