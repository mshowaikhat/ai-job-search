// What each screen offers, rendered to static markup in both languages.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RefreshStatus } from "../src/components/Refresh.tsx";
import { ScreenBody } from "../src/components/Screens.tsx";
import type { Status } from "../src/lib/api.ts";
import type { Lang } from "../src/lib/format.ts";
import { LangProvider } from "../src/lib/i18n.tsx";
import { ar } from "../src/messages/ar.ts";
import { en } from "../src/messages/en.ts";
import { SCREENS, type ScreenId } from "../src/screens.ts";

const MESSAGES = { en, ar };
const go = () => {};
const render = (id: ScreenId, lang: Lang, status: Status | null = null) =>
  renderToStaticMarkup(
    <LangProvider initial={lang}>
      <ScreenBody id={id} status={status} go={go} />
    </LangProvider>,
  );
const renderStatus = (lang: Lang, status: Status | null) =>
  renderToStaticMarkup(
    <LangProvider initial={lang}>
      <RefreshStatus status={status} />
    </LangProvider>,
  );
const status = (over: Partial<Status>): Status => ({ followedCompanies: 2, linkedin: false, newJobs: 0, lastRun: null, nextRun: null, refresh: null, ...over });
// The words of a message around its {placeholders}.
const words = (message: string) => message.split(/\{\w+\}/).map((part) => part.trim()).filter(Boolean);

for (const lang of ["en", "ar"] as const) {
  const m = MESSAGES[lang];
  describe(`screens (${lang})`, () => {
    test("every empty screen offers its next step as a button or a link", () => {
      for (const s of SCREENS.filter((s) => s.scenarios.includes("empty"))) {
        expect(`${s.id}: ${/<button|<a /.test(render(s.id, lang))}`).toBe(`${s.id}: true`);
      }
    });

    test("Companies offers suggestions first, then adding one", () => {
      const html = render("companies", lang);
      expect(html.indexOf(m["companies.suggest"])).toBeGreaterThan(-1);
      expect(html.indexOf(m["companies.add"])).toBeGreaterThan(html.indexOf(m["companies.suggest"]));
      expect(html).toContain('data-slot="suggestions"');
    });

    test("Inbox offers the first check, and after one a way to follow more companies", () => {
      const first = render("inbox", lang, status({}));
      expect(first).toContain(m["inbox.refresh"]);
      expect(first).not.toContain(m["inbox.empty.more"]);
      const checked = render("inbox", lang, status({ lastRun: { at: new Date().toISOString(), ok: true } }));
      expect(checked).toContain(m["inbox.empty.more"]);
      expect(checked).toContain('href="/companies"');
      expect(checked).not.toContain(m["inbox.refresh"]);
    });

    test("Inbox points to Companies when nothing is followed and LinkedIn is off", () => {
      const html = render("inbox", lang, status({ followedCompanies: 0 }));
      expect(html).toContain('href="/companies"');
      expect(html).not.toContain(m["inbox.refresh"]);
      expect(render("inbox", lang, status({ followedCompanies: 0, linkedin: true }))).toContain(m["inbox.refresh"]);
    });

    test("Companies counts the companies already followed instead of saying there are none", () => {
      expect(render("companies", lang, status({ followedCompanies: 0 }))).toContain(m["companies.empty.title"]);
      const html = render("companies", lang, status({ followedCompanies: 3 }));
      expect(html).toContain(m["companies.following"].replace("{n}", "3"));
      expect(html).not.toContain(m["companies.empty.title"]);
    });

    test("Tracker and Less of this point back to Inbox", () => {
      for (const id of ["tracker", "less"] as const) {
        const html = render(id, lang);
        expect(html).toContain('href="/"');
        expect(html).toContain(m[`${id}.empty.body`]);
      }
    });

    test("Settings is never empty, and is the only screen with a language control", () => {
      const html = render("settings", lang);
      expect(html).toContain(m["settings.language"]);
      expect(html).toContain('aria-checked="true"');
      for (const s of SCREENS.filter((s) => s.id !== "settings")) expect(render(s.id, lang)).not.toContain("العربية");
    });
  });

  describe(`refresh status (${lang})`, () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();

    test("says nothing until the server answers, then when it last checked", () => {
      expect(renderStatus(lang, null)).toBe("");
      expect(renderStatus(lang, status({}))).toContain(m["status.never"]);
      const ran = renderStatus(lang, status({ lastRun: { at: hourAgo, ok: true } }));
      for (const part of words(m["status.checked"])) expect(ran).toContain(part);
      expect(ran).not.toContain(m["status.never"]);
      expect(ran).not.toContain(m["status.problem"]);
    });

    test("names the next check only once there is a schedule", () => {
      const next = words(m["status.nextToday"])[0]!;
      expect(renderStatus(lang, status({ lastRun: { at: hourAgo, ok: true } }))).not.toContain(next);
      expect(renderStatus(lang, status({ lastRun: { at: hourAgo, ok: true }, nextRun: new Date(Date.now() + 60_000).toISOString() }))).toContain(next);
    });

    test("a check that could not read every page says so, in place of the next check", () => {
      const html = renderStatus(lang, status({ lastRun: { at: hourAgo, ok: false }, nextRun: new Date(Date.now() + 60_000).toISOString() }));
      expect(html).toContain(m["status.problem"].replace("'", "&#x27;"));
      expect(html).not.toContain(words(m["status.nextToday"])[0]!);
    });

    test("a running check shows how far it is, in place of the last one", () => {
      const run = (sources: NonNullable<Status["refresh"]>["sources"]) => status({ lastRun: { at: hourAgo, ok: true }, refresh: { id: 1, startedAt: hourAgo, sources, finished: null } });
      expect(renderStatus(lang, run([{ source: "a", state: "running" }]))).toContain(m["status.running"]);
      // The status reads only each source's state, so the finished one needs no report here.
      const two = renderStatus(lang, run([{ source: "a", state: "done", report: undefined as never }, { source: "b", state: "running" }]));
      expect(two).toContain(m["status.progress"].replace("{done}", "1").replace("{total}", "2"));
      for (const part of words(m["status.checked"])) expect(two).not.toContain(part);
    });
  });
}
