// What each screen offers, rendered to static markup in both languages.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { reasonOf, refreshView, RefreshControl } from "../src/components/Refresh.tsx";
import { ScreenBody, type Loaded } from "../src/components/Screens.tsx";
import { COMPANIES_KEY, INBOX_KEY, RULES_KEY, SUGGESTIONS_KEY, TRACKER_KEY, type Application, type Followed, type InboxJob, type Status } from "../src/lib/api.ts";
import { formatRelative, pluralForm, type Lang } from "../src/lib/format.ts";
import { LangProvider } from "../src/lib/i18n.tsx";
import { ar } from "../src/messages/ar.ts";
import { en } from "../src/messages/en.ts";
import { SCREENS, type ScreenId } from "../src/screens.ts";

const MESSAGES = { en, ar };
const go = () => {};
const ready = (status: Status | null): Loaded => ({ status, pending: false, failed: false, retry: () => {} });
// `companies` is what the follow list query already holds; without it the query is still loading. `inbox` is the
// Inbox list and `tracker` the Tracker's applications, each empty unless given. No "Less of this" rules yet.
const render = (id: ScreenId, lang: Lang, loaded: Status | null | Loaded = null, companies?: Followed[], inbox: InboxJob[] = [], tracker: Application[] = []) => {
  const client = new QueryClient();
  if (companies) client.setQueryData(COMPANIES_KEY, companies);
  client.setQueryData(INBOX_KEY, inbox);
  client.setQueryData(TRACKER_KEY, tracker);
  client.setQueryData(RULES_KEY, []);
  const props = loaded !== null && "pending" in loaded ? loaded : ready(loaded);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <LangProvider initial={lang}>
        <ScreenBody id={id} {...props} go={go} />
      </LangProvider>
    </QueryClientProvider>,
  );
};
const renderStatus = (lang: Lang, status: Status | null, failed = false) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <LangProvider initial={lang}>
        <RefreshControl status={status} failed={failed} />
      </LangProvider>
    </QueryClientProvider>,
  );
const status = (over: Partial<Status>): Status => ({
  followedCompanies: 2, linkedin: false, newJobs: 0, freshJobs: 0, newSince: null, lessOfThis: { unreviewedSkips: 0, nudge: false, proposed: 0 }, lastRun: null, nextRun: null,
  refresh: null, activity: { phase: "idle" }, texts: null, schedule: { installed: null, nextRun: null, checkedAt: null, saving: false, error: null }, scoring: { chosen: true, waiting: 0, waitingText: 0, failed: 0, run: null }, ...over,
});
const followed: Followed[] = [{ name: "Example Co", careersUrl: "https://jobs.example.com/careers", health: { state: "unchecked" }, readFrom: null }];
// The words of a message around its {placeholders}.
const words = (message: string) => message.split(/\{\w+\}/).map((part) => part.trim()).filter(Boolean);

for (const lang of ["en", "ar"] as const) {
  const m = MESSAGES[lang];
  describe(`screens (${lang})`, () => {
    test("every empty screen offers its next step as a button or a link", () => {
      for (const s of SCREENS.filter((s) => s.scenarios.includes("empty"))) {
        expect(`${s.id}: ${/<button|<a /.test(render(s.id, lang, status({ followedCompanies: 0 }), []))}`).toBe(`${s.id}: true`);
      }
    });

    test("Companies lists the companies followed, then offers suggestions", () => {
      const html = render("companies", lang, null, followed);
      expect(html).toContain(m["companies.count.one"].replace("{n}", "1"));
      expect(html).toContain("jobs.example.com");
      expect(html.indexOf(m["companies.suggest"])).toBeGreaterThan(html.indexOf("Example Co"));
      expect(html).toContain('data-slot="suggestions"');
      // Someone who already follows companies is not told what following does.
      expect(html).not.toContain(m["companies.empty.title"]);
      expect(html).not.toContain(m["companies.empty.body"]);
    });

    test("each company card says how it is read in a word beside an icon, and offers an action only when one helps", () => {
      const at = new Date(Date.now() - 20 * 60_000).toISOString();
      const card = (name: string, health: Followed["health"]): Followed => ({ name, careersUrl: `https://${name}.example/careers`, health, readFrom: null });
      const cards = [
        card("works", { state: "working", openJobs: 6, onBoard: 6, checkedAt: at }),
        card("quiet", { state: "needs_look", reason: "found_none", checkedAt: at }),
        card("down", { state: "cant_reach", checkedAt: at, lastReachedAt: null }),
        card("lost", { state: "cant_reach", checkedAt: at, lastReachedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() }),
        card("fresh", { state: "unchecked" }),
      ];
      const html = render("companies", lang, null, cards);
      const of = (name: string) => html.split('data-slot="company"').find((part) => part.includes(`${name}.example`)) ?? "";
      const has = (name: string, ...texts: string[]) => texts.forEach((x) => expect(`${name}: ${of(name).includes(x)}`).toBe(`${name}: true`));
      const lacks = (name: string, ...texts: string[]) => texts.forEach((x) => expect(`${name}: ${of(name).includes(x)}`).toBe(`${name}: false`));

      has("works", m["companies.health.working"], m[`companies.openJobs.${pluralForm(6, lang)}`].replace("{n}", "6"));
      lacks("works", "data-action=\"fix-link\"", "data-action=\"try-again\"");
      has("quiet", m["companies.health.needs_look"], m["companies.fact.found_none"], 'data-action="fix-link"');
      has("down", m["companies.health.cant_reach"], m["companies.fact.neverReached"], 'data-action="try-again"');
      // Reached before, it says when (taste review: "not reached yet" on a company that had been reached).
      has("lost", m["companies.health.cant_reach"], m["companies.fact.lastReached"].replace("{when}", ""), 'data-action="try-again"');
      lacks("lost", m["companies.fact.neverReached"]);
      // Not checked yet, its status and Check now say it all: no fact line repeating "refresh" (taste review).
      has("fresh", m["companies.health.unchecked"], 'data-action="check-now"');
      lacks("fresh", "data-action=\"fix-link\"", "data-action=\"try-again\"");
      // Every card has its menu, and every status has an icon beside its word.
      expect(html.split('data-action="company-menu"').length - 1).toBe(5);
      expect(html.split('data-slot="health"').slice(1).every((part) => part.slice(0, part.indexOf("</p>")).includes("<svg"))).toBe(true);
    });

    test("a card names its check time only when it differs from the last check the bar names", () => {
      const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
      const daysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString();
      const card = (name: string, checkedAt: string): Followed => ({
        name, careersUrl: `https://${name}.example/careers`, health: { state: "working", openJobs: 2, onBoard: 2, checkedAt }, readFrom: null,
      });
      const html = render("companies", lang, status({ lastRun: { at: hourAgo, ok: true, okAt: hourAgo } }), [card("same", hourAgo), card("stale", daysAgo)]);
      const of = (name: string) => html.split('data-slot="company"').find((part) => part.includes(`${name}.example`)) ?? "";
      const checked = (iso: string) => m["status.checked"].replace("{when}", formatRelative(new Date(iso), new Date(), lang));
      expect(of("same")).not.toContain(checked(hourAgo));
      expect(of("stale")).toContain(checked(daysAgo));
    });

    test("Companies with none followed says so, offers adding one and lists suggestions under it", () => {
      const html = render("companies", lang, null, []);
      expect(html).toContain(m["companies.empty.title"]);
      expect(html).toContain('data-action="add-company"');
      expect(html).toContain(m["companies.suggested"]);
      expect(html).toContain('data-slot="suggestions"');
    });

    test("a suggestion's second line is its sector and city when known, and nothing otherwise", () => {
      const client = new QueryClient();
      client.setQueryData(COMPANIES_KEY, []);
      const suggestion = (name: string, more: object = {}) => ({ name, careersUrl: null, open: 4, matches: 2, checkedAt: "2026-12-01T00:00:00Z", ...more });
      client.setQueryData(SUGGESTIONS_KEY, [suggestion("Known Co", { sector: "banking", city: "riyadh" }), suggestion("Unknown Co")]);
      const html = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <LangProvider initial={lang}>
            <ScreenBody id="companies" {...ready(null)} go={go} />
          </LangProvider>
        </QueryClientProvider>,
      );
      const card = (name: string) => html.split('data-slot="suggestion"').find((part) => part.includes(name)) ?? "";
      expect(card("Known Co")).toContain(m["companies.sector.banking"]);
      expect(card("Known Co")).toContain(m["companies.city.riyadh"]);
      expect(card("Unknown Co")).not.toContain('data-slot="sector"');
    });

    test("the companies header says in one short sentence how many need acting on", () => {
      const at = new Date().toISOString();
      const card = (name: string, health: Followed["health"]): Followed => ({ name, careersUrl: `https://${name}.example/careers`, health, readFrom: null });
      const html = render("companies", lang, null, [
        card("a", { state: "needs_look", reason: "found_none", checkedAt: at }),
        card("b", { state: "needs_look", reason: "found_none", checkedAt: at }),
        card("c", { state: "cant_reach", checkedAt: at, lastReachedAt: null }),
        card("d", { state: "working", openJobs: 2, onBoard: 2, checkedAt: at }),
        card("e", { state: "unchecked" }),
      ]);
      // Two that need a look and one that cannot be reached: three with a health problem, said once. The one not checked
      // yet has Check now on its card but is waiting, not a problem, so it is not counted.
      expect(html).toContain(m[`companies.summary.acting.${pluralForm(3, lang)}`].replace("{n}", "3"));
      // The header holds Add a company; the bar does not.
      expect(html.split('data-slot="companies-header"')[1]).toContain('data-action="add-company"');
    });

    test("a screen waiting on the server says so instead of an empty state that may be untrue", () => {
      const inbox = render("inbox", lang, { status: null, pending: true, failed: false, retry: () => {} });
      expect(inbox).toContain(m["state.loading"]);
      expect(inbox).not.toContain(m["inbox.none.checked"]);
      expect(render("companies", lang)).toContain(m["state.loading"]);
    });

    test("a screen that cannot reach the server says so and offers to try again", () => {
      const inbox = render("inbox", lang, { status: null, pending: false, failed: true, retry: () => {} });
      expect(inbox).toContain(m["state.failed.inbox"]);
      expect(inbox).toContain(m["state.retry"]);
      expect(inbox).toContain(m["state.failed.why"]);
      expect(inbox).not.toContain(m["inbox.none.checked"]);
      // It reads as a failure, not an empty screen: the heading is red and wears the error icon.
      expect(inbox).toMatch(/data-state="error"/);
      expect(inbox).toMatch(/<h2 id="empty-title" class="[^"]*text-danger-text[^"]*"><span[^>]*><svg/);
    });

    test("Inbox offers the first check, and after one a way to follow more companies", () => {
      const first = render("inbox", lang, status({}));
      expect(first).toContain(m["inbox.none.first"]);
      expect(first).toContain(m["inbox.refresh"]);
      expect(first).not.toContain(m["inbox.empty.more"]);
      const checked = render("inbox", lang, status({ lastRun: { at: new Date().toISOString(), ok: true, okAt: new Date().toISOString() } }));
      expect(checked).toContain(m["inbox.empty.more"]);
      expect(checked).toContain('href="/companies"');
      expect(checked).not.toContain('data-action="refresh-first"');
      // One line and one next step, the same layout as every Inbox with no jobs: no heading, no list and job frame.
      expect(checked).toContain(m["inbox.none.checked"]);
      expect(checked).not.toContain("<h2");
      expect(checked).not.toContain("data-split");
    });

    test("Inbox rows show the posting date, the band word and never the score, and mark the jobs of the New group", () => {
      const day = 86_400_000;
      const job = (over: Partial<InboxJob>): InboxJob => ({
        id: over.title ?? "x", title: "x", company: "Example Co", location: "Riyadh", remote: null, postedAt: null, firstSeen: new Date().toISOString(),
        url: "https://jobs.example.com/1", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: true, score: null, labels: [], ...over,
      });
      const jobs = [
        job({ title: "Senior Data Analyst", postedAt: new Date(Date.now() - 2 * day).toISOString(), seen: false, score: { score: 87, band: "strong", fit: "strong", reasons: ["SQL"], gaps: [], verdicts: null } }),
        job({ title: "Product Analyst", fresh: false }),
      ];
      const html = render("inbox", lang, status({ newJobs: 2, freshJobs: 2, lastRun: { at: new Date().toISOString(), ok: true, okAt: new Date().toISOString() } }), undefined, jobs);
      const rows = html.split("data-row-button").slice(1);
      expect(rows).toHaveLength(2);
      // One date vocabulary: every row's date line says when the job was posted, or that the posting gives no date.
      const posted = new RegExp(`^${m["inbox.posted"].replace("{when}", ".+")}$`);
      const dates = rows.map((r) => r.split('data-slot="posted">')[1]?.split("</span>")[0] ?? "");
      expect(dates.every((d) => posted.test(d) || d === m["inbox.postedUnknown"])).toBe(true);
      expect(posted.test(dates[0]!)).toBe(true);
      expect(dates[1]).toBe(m["inbox.postedUnknown"]);
      expect(rows[0]).toContain(m["inbox.band.strong"]);
      expect(rows[0]).toContain('data-band="strong"');
      expect(rows[0]).not.toContain(m["inbox.notScored"]);
      expect(rows[1]).toContain(m["inbox.notScored"]);
      expect(rows[0]).not.toContain("87");
      // With no job scored at all, the status line says so once and no row repeats it (rows label only the exception).
      const none = render("inbox", lang, status({ newJobs: 2, freshJobs: 2 }), undefined, [job({ title: "A" }), job({ title: "B" })]).split("data-row-button").slice(1);
      expect(none.map((r) => r.slice(0, r.indexOf("</li>")).includes(m["inbox.notScored"]))).toEqual([false, false]);
      // The blue dot marks every job in the "New" group, opened or not, and the heading says what it means.
      expect(rows[0]).toContain('data-slot="new-dot"');
      expect(rows[1]).not.toContain('data-slot="new-dot"');
      expect(html.slice(html.indexOf('id="group-fresh"')).split(m["inbox.group.fresh"])[0]).toContain("bg-new");
      expect(html).toContain(m["inbox.group.fresh"]);
      expect(html).toContain(m["inbox.group.earlier"]);
      expect(html).not.toContain(m["inbox.none.checked"]);
    });

    test("pay read as numbers is said in the page's language; pay only in words stays as the posting wrote it", () => {
      const base = { id: "p", title: "Data Analyst", company: null, location: null, remote: null, postedAt: null, firstSeen: new Date().toISOString(),
        url: "https://jobs.example.com/1", employmentType: null, summary: null, fresh: true, seen: false, score: null, labels: [] };
      const text = "SAR 15,000 to 19,000 a month";
      const read = render("inbox", lang, status({ newJobs: 1, freshJobs: 1 }), undefined, [{ ...base, salaryText: text, salary: { min: 15_000, max: 19_000, currency: "SAR", period: "month" } }]);
      const salary = read.split('data-slot="salary"')[1]!.split("</bdi>")[0]!;
      expect(salary).toContain("15,000");
      expect(salary).toContain("19,000");
      expect(salary).toContain(m["salary.period.month"]);
      expect(salary.includes("SAR")).toBe(lang === "en");
      const words = render("inbox", lang, status({ newJobs: 1, freshJobs: 1 }), undefined, [{ ...base, salaryText: "Competitive", salary: null }]);
      expect(words).toContain("Competitive");
    });

    test("with no AI chosen, the Inbox says so plainly and offers the way to choose, never a model", () => {
      const jobs: InboxJob[] = [{ id: "a", title: "Data Analyst", company: null, location: null, remote: null, postedAt: null, firstSeen: new Date().toISOString(),
        url: "https://jobs.example.com/1", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: false, score: null, labels: [] }];
      const html = render("inbox", lang, status({ newJobs: 1, freshJobs: 1, scoring: { chosen: false, waiting: 1, waitingText: 0, failed: 0, run: null } }), undefined, jobs);
      expect(html).toContain(m["scoring.choose"]);
      expect(html).toContain('data-action="choose-ai"');
      expect(html).not.toContain('data-action="score"');
      // In words an everyday user knows, once: beside the shown job's "Not scored yet", so the job's own state carries its
      // next step and the list does not repeat it; it leads to Settings, where the AI is chosen.
      expect(html.split(m["scoring.choose"])).toHaveLength(2);
      expect(html).toContain('href="/settings"');
      expect(html.split('data-slot="not-scored-next"')[1]).toContain('data-action="choose-ai"');
      if (lang === "en") expect(m["scoring.choose"]).not.toMatch(/\bAI\b/);
    });

    test("jobs waiting for a score get one muted line with Score now, and no row repeats it while none is scored", () => {
      const jobs: InboxJob[] = ["a", "b"].map((id) => ({ id, title: `Job ${id}`, company: null, location: null, remote: null, postedAt: null, firstSeen: new Date().toISOString(),
        url: "https://jobs.example.com/1", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: true, score: null, labels: [] }));
      const html = render("inbox", lang, status({ newJobs: 2, freshJobs: 2, scoring: { chosen: true, waiting: 2, waitingText: 0, failed: 0, run: null } }), undefined, jobs);
      expect(html.split(m[`scoring.unscored.${pluralForm(2, lang)}`].replace("{n}", "2"))).toHaveLength(2);
      expect(html.split(m["scoring.scoreNow"])).toHaveLength(2);
      expect(html.split("data-row-button").slice(1).map((r) => r.includes('data-slot="not-scored"'))).toEqual([false, false]);
    });

    test("scoring and suggested rules share one status line over the list, each with its own action that does not repeat it", () => {
      const jobs: InboxJob[] = ["a", "b"].map((id) => ({ id, title: `Job ${id}`, company: null, location: null, remote: null, postedAt: null, firstSeen: new Date().toISOString(),
        url: "https://jobs.example.com/1", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: true, score: null, labels: [] }));
      const html = render("inbox", lang, status({ newJobs: 2, freshJobs: 2, scoring: { chosen: true, waiting: 2, waitingText: 0, failed: 0, run: null }, lessOfThis: { unreviewedSkips: 0, nudge: false, proposed: 2 } }), undefined, jobs);
      const line = html.split('data-slot="inbox-line"')[1]!.split('aria-labelledby="group-')[0]!;
      expect(line).toContain('data-slot="scoring-status"');
      expect(line).toContain('data-slot="less-line"');
      const fact = m[`less.suggested.${pluralForm(2, lang)}`].replace("{n}", "2");
      expect(line).toContain(fact);
      // Neither action's words are already in the facts beside them (DESIGN: nothing said twice).
      for (const action of [m["less.review"], m["scoring.scoreNow"]]) expect(fact.toLowerCase()).not.toContain(action.toLowerCase());
      expect(html.split('data-slot="inbox-line"')).toHaveLength(2);
    });

    test("while a check runs, an empty Inbox says it is checking, not that there is nothing", () => {
      const running = status({ lastRun: { at: new Date().toISOString(), ok: true, okAt: new Date().toISOString() }, refresh: { id: 1, startedAt: new Date().toISOString(), finished: null, sources: [] } as never });
      const html = render("inbox", lang, running);
      expect(html).toContain(m["inbox.none.checking"]);
      // One line and its next step, as every Inbox with no jobs has: no placeholder rows promising jobs on their way, no
      // empty list and job frame, and no heading repeating the bar's "Checking 1 of 2".
      expect(html).not.toContain(`data-slot="skeleton-rows"`);
      expect(html).not.toContain("data-split");
      expect(html.split('data-slot="inbox-checking"')[1]).toContain('href="/companies"');
      expect(html.split('data-slot="inbox-checking"')[1]).not.toContain("<h2");
      expect(html).not.toContain(m["inbox.none.checked"]);
    });

    test("after a check that could not read every company, an empty Inbox says what it means in a muted line and offers to check again", () => {
      const at = new Date().toISOString();
      const all = status({ lastRun: { at, ok: false, okAt: null }, refresh: { id: 1, startedAt: at, finished: { at, ok: false, error: null }, sources: [{ source: "company:A", state: "done", searches: { done: 1, of: 1 }, report: { outcome: "error", error: "timed out" } }] } as never });
      const html = render("inbox", lang, all);
      expect(html).toContain(m["inbox.missed.all"]);
      expect(html.split(m["refresh.again"])).toHaveLength(2);
      expect(html).not.toContain(m["inbox.empty.more"]);
      // The bar's button already says the failure in red; the page has no second red heading.
      expect(html).not.toContain("<h2");
      expect(html).not.toContain("text-danger-text");
      expect(render("inbox", lang, status({ lastRun: { at, ok: false, okAt: at } }))).toContain(m["inbox.missed.some"]);
    });

    test("a failed check never hides jobs already in the Inbox: it is the status line over them, with Check all again", () => {
      const at = new Date().toISOString();
      const all = status({ newJobs: 1, freshJobs: 1, lastRun: { at, ok: false, okAt: null }, refresh: { id: 1, startedAt: at, finished: { at, ok: false, error: null }, sources: [{ source: "company:A", state: "done", searches: { done: 1, of: 1 }, report: { outcome: "error", error: "timed out" } }] } as never });
      const kept: InboxJob = { id: "k", title: "Data Analyst", company: "Example Co", location: null, remote: null, postedAt: null, firstSeen: at,
        url: "https://jobs.example.com/1", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: false, score: null, labels: [] };
      const html = render("inbox", lang, all, undefined, [kept]);
      expect(html).toContain("data-row-button");
      expect(html).toContain("Data Analyst");
      const line = html.split('data-slot="inbox-line"')[1]!.split('aria-labelledby="group-')[0]!;
      expect(line).toContain(m["inbox.missed.all"]);
      expect(line).toContain(m["refresh.again"]);
      expect(html.indexOf("Data Analyst")).toBeGreaterThan(html.indexOf(m["inbox.missed.all"]));
      expect(html).not.toContain('data-state="error"');
    });

    test("Inbox points to Companies when nothing is followed and LinkedIn is off", () => {
      const html = render("inbox", lang, status({ followedCompanies: 0 }));
      expect(html).toContain('href="/companies"');
      expect(html).not.toContain('data-action="refresh"');
      expect(render("inbox", lang, status({ followedCompanies: 0, linkedin: true }))).toContain(m["inbox.refresh"]);
    });

    // Less of this has its own tests in less_screen.test.tsx.
    test("Tracker points back to Inbox", () => {
      const html = render("tracker", lang);
      expect(html).toContain('href="/"');
      expect(html).toContain(m["tracker.empty.body"]);
    });

    test("Tracker shows a column per stage in pipeline order, and a quiet application says how long it has waited", () => {
      const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
      const app = (key: string, stage: Application["stage"], status: string, daysAgo: number): Application => ({
        key, company: "Example Co", role: `Role ${key}`, status, stage, date: iso(daysAgo), deadline: null, lastActivity: iso(daysAgo),
      });
      const html = render("tracker", lang, null, undefined, [], [app("row-1", "applied", "applied", 41), app("row-2", "applied", "applied", 3), app("row-3", "ended", "rejected", 50), app("row-4", "drafted", "drafted", 45)]);
      const at = (key: string) => html.indexOf(m[key as keyof typeof m]);
      const stages = ["drafted", "applied", "interview", "offer", "ended"].map((s) => at(`tracker.stage.${s}`));
      expect(stages.every((p, i) => p > 0 && (i === 0 || p > stages[i - 1]!))).toBe(true);
      // Only the application sent 41 days ago is nudged; a draft is never waiting on a reply.
      expect(html.split('data-slot="nudge"').length - 1).toBe(1);
      expect(html).toContain("41");
      expect(html).toContain(m["tracker.ending.rejected"]);
      expect(html).toContain(m["tracker.none.offer"]);
      expect(html).not.toContain("·");
    });

    test("Settings is never empty, and is the only screen with a language control", () => {
      const html = render("settings", lang);
      expect(html).toContain(m["settings.language"]);
      expect(html).toContain('aria-checked="true"');
      for (const s of SCREENS.filter((s) => s.id !== "settings")) expect(render(s.id, lang)).not.toContain("العربية");
    });
  });

  describe(`refresh button (${lang})`, () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const run = (sources: NonNullable<Status["refresh"]>["sources"], finished = false) =>
      status({ lastRun: { at: hourAgo, ok: true, okAt: hourAgo }, refresh: { id: 1, startedAt: hourAgo, sources, finished: finished ? { at: hourAgo, ok: true, error: null } : null } });
    const ok = { outcome: "ok" } as never;
    const error = (message: string) => ({ outcome: "error", error: message }) as never;

    test("holds a text-height line until the server answers, then is one button that says when it last checked", () => {
      const waiting = renderStatus(lang, null);
      expect(waiting).toContain('aria-hidden="true"');
      expect(waiting).not.toContain("<button");
      // Out of reach with no check remembered, the bar draws nothing: the screen's Try again is the one retry, and a
      // bare icon would read as a button disabled for no stated reason. Its slot stays reserved, empty and hidden, so
      // the gear beside it keeps its place.
      const out = renderStatus(lang, null, true);
      expect(out).toContain('data-slot="refresh-slot"');
      expect(out).toContain('aria-hidden="true"');
      expect(out.replace(/<[^>]+>/g, "")).toBe("");
      expect(out).not.toContain("<button");
      expect(renderStatus(lang, status({}))).toContain(m["refresh.checkNow"]);
      const ran = renderStatus(lang, status({ lastRun: { at: hourAgo, ok: true, okAt: hourAgo } }));
      for (const part of words(m["status.checked"])) expect(ran).toContain(part);
      expect((ran.match(/<button/g) ?? []).length).toBe(1);
      expect(ran).toContain(m["refresh.action"]);
    });

    test("never names the next check: it lives in Settings", () => {
      const html = renderStatus(lang, status({ lastRun: { at: hourAgo, ok: true, okAt: hourAgo }, nextRun: new Date(Date.now() + 60_000).toISOString() }));
      expect(html).not.toContain(m["status.today"]);
      expect(html).not.toContain(m["status.noSchedule"]);
    });

    test("a check that could not read every page says so with a word and an icon on the button", () => {
      const html = renderStatus(lang, status({ lastRun: { at: hourAgo, ok: false, okAt: null } }));
      expect(html).toContain('data-problem=""');
      expect(html).toContain(m["refresh.someFailed"]);
      const counted = renderStatus(lang, run([{ source: "company:Example Co", state: "done", searches: { done: 1, of: 1 }, report: ok }, { source: "company:Sample Health", state: "done", searches: { done: 1, of: 1 }, report: error("timed out after 120s") }], true));
      expect(counted).toContain(m["refresh.failed.one"].replace("{n}", "1"));
    });

    test("after a check whose every read failed, the button says when a read last worked, and names what failed", () => {
      const now = new Date().toISOString();
      const html = renderStatus(lang, status({ lastRun: { at: now, ok: false, okAt: hourAgo }, refresh: { id: 1, startedAt: now, finished: { at: now, ok: true, error: null }, sources: [
        { source: "company:Example Co", state: "done", searches: { done: 1, of: 1 }, report: error("timed out after 120s") },
        { source: "company:Sample Health", state: "done", searches: { done: 1, of: 1 }, report: error("HTTP 410 gone") },
      ] } }));
      expect(html).toContain(m["status.checked"].replace("{when}", formatRelative(new Date(hourAgo), new Date(), lang)));
      expect(html).not.toContain(formatRelative(new Date(), new Date(), lang));
      expect(html).toContain(m[`refresh.failed.${pluralForm(2, lang)}`].replace("{n}", "2"));
      // Nothing ever read: it has not checked yet, whatever the time of the failed check.
      expect(renderStatus(lang, status({ lastRun: { at: now, ok: false, okAt: null } }))).toContain(m["status.never"]);
    });

    test("a running check counts the company being checked on the button, which opens their list", () => {
      // One done and the second under way: the second of two (taste review: it read "1 of 2").
      const two = renderStatus(lang, run([{ source: "company:Example Co", state: "done", searches: { done: 1, of: 1 }, report: ok }, { source: "company:Sample Health", state: "running", searches: { done: 1, of: 1 } }]));
      expect(two).toContain(m["refresh.running"].replace("{at}", "2").replace("{total}", "2"));
      // The first being read is the first of two, and the count never runs past the total.
      expect(renderStatus(lang, run([{ source: "company:Example Co", state: "running", searches: { done: 1, of: 1 } }, { source: "company:Sample Health", state: "waiting", searches: { done: 1, of: 1 } }]))).toContain(m["refresh.running"].replace("{at}", "1").replace("{total}", "2"));
      expect(renderStatus(lang, run([{ source: "company:Example Co", state: "done", searches: { done: 1, of: 1 }, report: ok }, { source: "company:Sample Health", state: "done", searches: { done: 1, of: 1 }, report: ok }]))).toContain(m["refresh.running"].replace("{at}", "2").replace("{total}", "2"));
      expect(two).toContain('data-working=""');
      expect(two).toContain('aria-haspopup="dialog"');
    });
  });

  describe(`refresh sources (${lang})`, () => {
    test("names each source as a person knows it, with its state and why it failed", () => {
      const view = refreshView(
        status({
          refresh: {
            id: 1,
            startedAt: new Date().toISOString(),
            finished: null,
            sources: [
              { source: "company:Example Co", state: "done", searches: { done: 1, of: 1 }, report: { outcome: "ok" } as never },
              { source: "company:Sample Health", state: "done", searches: { done: 1, of: 1 }, report: { outcome: "error", error: "timed out after 120s" } as never },
              { source: "linkedin-search", state: "running", searches: { done: 1, of: 1 } },
              { source: "jobindex-search", state: "waiting", searches: { done: 1, of: 1 } },
            ],
          },
        }),
        false,
      );
      expect(view.kind === "running" && view.rows.map(({ name, state, reason }) => ({ name, state, reason }))).toEqual([
        { name: "Example Co", state: "done", reason: null },
        { name: "Sample Health", state: "failed", reason: "timeout" },
        { name: "LinkedIn", state: "working", reason: null },
        { name: "Jobindex", state: "waiting", reason: null },
      ]);
      expect(view.kind === "running" && view.done).toBe(2);
      for (const s of ["waiting", "working", "done", "failed"] as const) expect(m[`refresh.source.${s}`]).toBeTruthy();
    });

    test("words a failure by what a person can do about it", () => {
      expect(reasonOf("timed out after 120s")).toBe("timeout");
      expect(reasonOf("fetch failed: getaddrinfo ENOTFOUND jobs.example.com")).toBe("offline");
      expect(reasonOf("HTTP 404 from https://jobs.example.com")).toBe("gone");
      expect(reasonOf("unexpected token in JSON")).toBe("other");
    });

    test("without a run of its own, the companies whose last read failed are the list", () => {
      const companies: Followed[] = [
        { ...followed[0]!, health: { state: "cant_reach", checkedAt: new Date().toISOString(), lastReachedAt: null } },
        { ...followed[0]!, name: "Sample Health", health: { state: "working", openJobs: 2, onBoard: 2, checkedAt: new Date().toISOString() } },
      ];
      const view = refreshView(status({ lastRun: { at: new Date().toISOString(), ok: false, okAt: null } }), false, companies);
      expect(view.kind === "idle" && view.failed.map((r) => r.name)).toEqual(["Example Co"]);
    });
  });
}
