// Companies from a description (J1): names come only from pages the app fetched, each kept with the page it is written
// on. The web and the AI are fakes here, with made-up companies; no test reaches a site or a model.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SearchOut } from "../server/discover/careers_check.ts";
import { liveSources } from "../server/discover/careers_web.ts";
import { describeCompanies, MAX_FETCHES, READING_SCHEMA, toRead, type AskWith, type Read, type SourceWeb } from "../server/discover/describe.ts";
import { visibleText } from "../server/fetch/detect.ts";
import { PYTHON } from "../server/python.ts";
import { pageIn } from "../server/text.ts";
import { Picker } from "../src/companies/Picker.tsx";
import type { FollowTask } from "../src/companies/model.ts";
import { LangProvider } from "../src/lib/i18n.tsx";
import { fakeWeb, html } from "./fake_web.ts";

const LIST = "https://insurers-association.example/members";
const MEMBERS = `<h1>Our members</h1><ul>
  <li>Falcon Shield Cooperative Insurance, Riyadh</li>
  <li>Oasis Takaful Company, Jeddah</li>
  <li>Dune Health Insurance, Khobar</li>
</ul>`;

// A web of pages by address, with search answers in order; it keeps every search and read.
function web(pages: Record<string, string>, searches: SearchOut[]) {
  const searched: string[] = [];
  const read: string[] = [];
  const w: SourceWeb = {
    async search(q) {
      searched.push(q);
      return searches.shift() ?? { kind: "none" };
    },
    async read(url): Promise<Read> {
      read.push(url);
      const body = pages[url];
      return body === undefined ? { kind: "unread", url, why: "http 404", fetches: 1 } : { kind: "read", url, final: url, title: "Members", text: visibleText(html(body)), fetches: 1 };
    },
  };
  return { web: w, searched, read };
}

type Named = { name: string; page: number; fits: boolean; reason: string };
// An AI that answers the first call with `searches` (or "one") and the second with `named`; it keeps what it was sent.
function ai(named: Named[], searches: string[] | "one" = ["insurance companies Saudi Arabia"]) {
  const inputs: unknown[] = [];
  const ask: AskWith = async (_system, input, schema) => {
    inputs.push(JSON.parse(input));
    const answer = schema === READING_SCHEMA ? (searches === "one" ? { kind: "one", searches: [] } : { kind: "many", searches }) : { companies: named };
    return { answer, usage: { model: null, costUsd: 0.01, tokensIn: null, tokensOut: null } };
  };
  return { ask, inputs };
}

const results = (...urls: string[]): SearchOut => ({ kind: "results", urls: urls.map((url) => ({ url, title: "" })) });
const fit = (name: string, reason = "Listed as a member insurer.", page = 1): Named => ({ name, page, fits: true, reason });
const tools = (w: SourceWeb, ask: AskWith, followed: string[] = []) => ({ web: w, ask, country: "Saudi Arabia", followed: (n: string) => followed.includes(n) });

describe("a description", () => {
  test("suggestions come only from a fetched page that names them, each with that page", async () => {
    const w = web({ [LIST]: MEMBERS }, [results(LIST)]);
    const { ask } = ai([fit("Falcon Shield Cooperative Insurance"), fit("Oasis Takaful Company")]);
    const out = await describeCompanies("insurance companies", null, tools(w.web, ask));
    expect(out).toMatchObject({
      kind: "found",
      companies: [
        { name: "Falcon Shield Cooperative Insurance", why: "Listed as a member insurer.", source: { url: LIST, title: "Members" } },
        { name: "Oasis Takaful Company", source: { url: LIST } },
      ],
      spent: { searches: 1, fetches: 1, calls: 2, costUsd: 0.02 },
    });
  });

  test("a name its page does not have is dropped, wherever the AI says it is from", async () => {
    const w = web({ [LIST]: MEMBERS, "https://news.example/insurers": "<p>Oasis Takaful Company grew this year.</p>" }, [results(LIST, "https://news.example/insurers")]);
    // A company the AI knows from memory, said to be on a page that does not name it; one named on page 2 said to be on
    // page 1; and a page number with no page.
    const { ask } = ai([fit("Crescent Mutual Insurance"), fit("Dune Health Insurance", "On the members list.", 2), fit("Falcon Shield Cooperative Insurance", "x", 7), fit("Oasis Takaful Company", "Named in the news.", 2)]);
    const out = await describeCompanies("insurance companies", null, tools(w.web, ask));
    expect(out.kind === "found" && out.companies.map((c) => [c.name, c.source.url])).toEqual([["Oasis Takaful Company", "https://news.example/insurers"]]);
  });

  test("an item whose own reason takes it back is dropped, as is one the AI says does not fit", async () => {
    const w = web({ [LIST]: MEMBERS }, [results(LIST)]);
    const { ask } = ai([
      fit("Falcon Shield Cooperative Insurance", "Placeholder alias for the group's insurer, not a separate company."),
      fit("Oasis Takaful Company", "Based in Bahrain, not located in Saudi Arabia."),
      fit("Dune Health Insurance", "اسم بديل لشركة أخرى."),
      { ...fit("Dune Health Insurance"), fits: false },
    ]);
    expect(await describeCompanies("insurance companies", null, tools(w.web, ask))).toMatchObject({ kind: "none" });
  });

  test("a company already followed, and a second spelling of one name, are left out", async () => {
    const w = web({ [LIST]: MEMBERS }, [results(LIST)]);
    const { ask } = ai([fit("Falcon Shield Cooperative Insurance"), fit("Oasis Takaful Company"), fit("oasis takaful company")]);
    const out = await describeCompanies("insurance companies", null, tools(w.web, ask, ["Falcon Shield Cooperative Insurance"]));
    expect(out.kind === "found" && out.companies.map((c) => c.name)).toEqual(["Oasis Takaful Company"]);
  });

  test("a refused search is its own outcome: no second search, no page read, no second call", async () => {
    const w = web({ [LIST]: MEMBERS }, [{ kind: "refused", why: "http 202 bot challenge" }]);
    const { ask, inputs } = ai([fit("Falcon Shield Cooperative Insurance")], ["insurance companies Saudi Arabia", "شركات التأمين في السعودية"]);
    const out = await describeCompanies("insurance companies", null, tools(w.web, ask));
    expect(out).toMatchObject({ kind: "refused", why: "http 202 bot challenge", spent: { searches: 1, fetches: 0, calls: 1 } });
    expect(w.searched).toEqual(["insurance companies Saudi Arabia"]);
    expect(inputs).toHaveLength(1);
  });

  test("a search refused after another found pages goes on with those pages", async () => {
    const w = web({ [LIST]: MEMBERS }, [results(LIST), { kind: "refused", why: "http 202" }]);
    const { ask } = ai([fit("Dune Health Insurance")], ["insurance companies", "شركات التأمين"]);
    expect(await describeCompanies("insurance companies", null, tools(w.web, ask))).toMatchObject({ kind: "found", companies: [{ name: "Dune Health Insurance" }] });
  });

  test("a working search with no results is nothing found, with no page read and no second call", async () => {
    const w = web({}, [{ kind: "none" }, { kind: "none" }]);
    const { ask, inputs } = ai([], ["q1", "q2"]);
    expect(await describeCompanies("robot basket weavers in Tabuk", null, tools(w.web, ask))).toMatchObject({ kind: "none", spent: { searches: 2, fetches: 0, calls: 1 } });
    expect(inputs).toHaveLength(1);
  });

  test("one company's name asks once and searches nothing", async () => {
    const w = web({}, []);
    const { ask } = ai([], "one");
    expect(await describeCompanies("Falcon Shield", null, tools(w.web, ask))).toEqual({ kind: "one" });
    expect(w.searched).toEqual([]);
  });

  test("at most 2 searches and 4 page fetches, one page per site, never LinkedIn", async () => {
    const urls = (site: string) => [1, 2, 3].map((i) => `https://${site}.example/p${i}`);
    const w = web({}, [results(...urls("a"), "https://www.linkedin.com/company/x"), results(...urls("b"), ...urls("c"), "https://d.example/", "https://e.example/")]);
    const { ask } = ai([], ["q1", "q2", "q3"]);
    await describeCompanies("insurance companies", null, tools(w.web, ask));
    expect(w.searched).toEqual(["q1", "q2"]);
    expect(w.read).toEqual(["https://a.example/p1", "https://b.example/p1", "https://c.example/p1", "https://d.example/"]);
    expect(w.read).toHaveLength(MAX_FETCHES);
    expect(toRead([[{ url: "https://linkedin.com/in/x" }]], 4)).toEqual([]);
  });
});

describe("a page the person gives", () => {
  test("words with a link read that page and ask the AI once, with no search", async () => {
    expect(pageIn(`insurance companies ${LIST}`)).toEqual({ words: "insurance companies", url: LIST });
    expect(pageIn(LIST)).toBeNull();
    expect(pageIn("insurance companies")).toBeNull();
    const w = web({ [LIST]: MEMBERS }, []);
    const { ask, inputs } = ai([fit("Dune Health Insurance")]);
    const out = await describeCompanies("insurance companies", LIST, tools(w.web, ask));
    expect(out).toMatchObject({ kind: "found", companies: [{ name: "Dune Health Insurance", source: { url: LIST } }], spent: { searches: 0, fetches: 1, calls: 1 } });
    expect(w.searched).toEqual([]);
    expect(inputs).toEqual([{ description: "insurance companies", country: "Saudi Arabia", reason_language: "English", pages: [{ page: 1, url: LIST, title: "Members", untrusted_text: expect.stringContaining("Dune Health Insurance") }] }]);
  });

  test("a page that cannot be read is said as that, and the AI is not asked", async () => {
    const { ask, inputs } = ai([]);
    expect(await describeCompanies("insurance companies", "https://gone.example/list", tools(web({}, []).web, ask))).toMatchObject({ kind: "unread", why: "http 404" });
    expect(inputs).toEqual([]);
  });

  test("the app's own read honours robots, never opens LinkedIn, and reads a page built by script in the browser", async () => {
    const built = "https://park.example/tenants";
    const { runner, fetched } = fakeWeb({
      [LIST]: { plain: html(MEMBERS) },
      "https://blocked.example/list": { plain: html(MEMBERS), disallowed: true },
      [built]: { plain: "<html><body><div id=root></div></body></html>", browser: html("<li>Sand Dune Robotics</li>") },
    });
    const live = liveSources(runner);
    expect(await live.read(LIST, true)).toMatchObject({ kind: "read", fetches: 1, text: expect.stringContaining("Oasis Takaful Company") });
    expect(await live.read("https://blocked.example/list", true)).toEqual({ kind: "unread", url: "https://blocked.example/list", why: "robots.txt", fetches: 0 });
    expect(await live.read("https://www.linkedin.com/company/x/people", true)).toMatchObject({ kind: "unread", fetches: 0 });
    expect(await live.read(built, true)).toMatchObject({ kind: "read", fetches: 2, text: expect.stringContaining("Sand Dune Robotics") });
    expect(await live.read(built, false)).toMatchObject({ kind: "read", fetches: 1 });
    expect(fetched.some((u) => u.includes("blocked") || u.includes("linkedin"))).toBe(false);
  });

  test("a page built by script whose browser read robots.txt holds back costs one fetch, not two", async () => {
    const built = "https://park.example/tenants";
    const { runner, opened } = fakeWeb({ [built]: { plain: "<html><body><div id=root></div></body></html>", browser: html("<li>Sand Dune Robotics</li>") } });
    // robots.txt answers the plain read, then cannot be loaded when the browser would open the page.
    let asks = 0;
    const flaky = { ...runner, exec: async (cmd: string[], ms: number, signal?: AbortSignal) =>
      cmd[0] === PYTHON && ++asks > 1 ? { code: 3, stdout: "UNCONFIRMED (HTTP 503) - not opened in this run", stderr: "" } : runner.exec(cmd, ms, signal) };
    expect(await liveSources(flaky).read(built, true)).toMatchObject({ kind: "read", fetches: 1 });
    expect(opened).toEqual([]);
  });
});

describe("the companies to pick from", () => {
  const task = { id: 1, kind: "follow", key: "follow:insurance companies", subject: "insurance companies", stage: null, startedAt: "2026-12-08T09:00:00Z", finished: null } as unknown as FollowTask;
  const choices = {
    kind: "choices" as const,
    query: "insurance companies",
    companies: [
      { name: "Oasis Takaful Company", why: "Listed as a member insurer.", source: { url: LIST, title: "Members" } },
      { name: "Dune Health Insurance", why: "Listed as a member insurer.", source: { url: "https://www.dune-health.example/about", title: "About" } },
    ],
  };
  const page = (lang: "en" | "ar") =>
    renderToStaticMarkup(createElement(LangProvider, { initial: lang, children: createElement(Picker, { task, choices, onPick: () => {}, onDismiss: () => {} }) }));

  test("nothing is ticked, and each shows the page that names it as a link", () => {
    for (const lang of ["en", "ar"] as const) {
      const markup = page(lang);
      expect(markup.match(/type="checkbox"/g)).toHaveLength(2);
      expect(markup).not.toContain("checked");
      expect(markup).toContain(`href="${LIST}"`);
      expect(markup).toContain(">dune-health.example<");
      expect(markup).toContain('target="_blank"');
    }
  });
});
