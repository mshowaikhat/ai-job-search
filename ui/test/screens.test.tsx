// What each empty screen offers, rendered to static markup in both languages.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ScreenBody } from "../src/components/Screens.tsx";
import type { Status } from "../src/lib/api.ts";
import type { Lang } from "../src/lib/format.ts";
import { LangProvider } from "../src/lib/i18n.tsx";
import { ar } from "../src/messages/ar.ts";
import { en } from "../src/messages/en.ts";
import type { ScreenId } from "../src/screens.ts";

const MESSAGES = { en, ar };
const go = () => {};
const render = (id: ScreenId, lang: Lang, status: Status | null = null) =>
  renderToStaticMarkup(
    <LangProvider initial={lang}>
      <ScreenBody id={id} status={status} go={go} />
    </LangProvider>,
  );
const status = (over: Partial<Status>): Status => ({ followedCompanies: 2, linkedin: false, newJobs: 0, lastRun: null, nextRun: null, refresh: null, ...over });

for (const lang of ["en", "ar"] as const) {
  const m = MESSAGES[lang];
  describe(`empty screens (${lang})`, () => {
    test("Companies offers suggestions first, then adding one", () => {
      const html = render("companies", lang);
      expect(html.indexOf(m["companies.suggest"])).toBeGreaterThan(-1);
      expect(html.indexOf(m["companies.add"])).toBeGreaterThan(html.indexOf(m["companies.suggest"]));
      expect(html).toContain('data-slot="suggestions"');
    });

    test("Inbox offers a check, and shows the last run once there is one", () => {
      expect(render("inbox", lang)).toContain(m["inbox.check"]);
      expect(render("inbox", lang)).not.toContain(m["inbox.lastRun"].split("{when}")[0]!.trim());
      const ran = render("inbox", lang, status({ lastRun: { at: new Date().toISOString(), ok: true } }));
      expect(ran).toContain(m["inbox.lastRun"].split("{when}")[0]!.trim());
      expect(ran).not.toContain(m["inbox.nextRun"].split("{when}")[0]!.trim());
      const scheduled = render("inbox", lang, status({ nextRun: new Date(Date.now() + 3_600_000).toISOString() }));
      expect(scheduled).toContain(m["inbox.nextRun"].split("{when}")[0]!.trim());
    });

    test("Inbox points to Companies when nothing is followed and LinkedIn is off", () => {
      const html = render("inbox", lang, status({ followedCompanies: 0 }));
      expect(html).toContain('href="/companies"');
      expect(html).not.toContain(m["inbox.check"]);
      expect(render("inbox", lang, status({ followedCompanies: 0, linkedin: true }))).toContain(m["inbox.check"]);
    });

    test("Companies counts the companies already followed instead of saying there are none", () => {
      expect(render("companies", lang, status({ followedCompanies: 0 }))).toContain(m["companies.empty.title"]);
      const html = render("companies", lang, status({ followedCompanies: 3 }));
      expect(html).toContain(m["companies.following"].replace("{n}", "3"));
      expect(html).not.toContain(m["companies.empty.title"]);
    });

    test("Tracker points back to Inbox", () => {
      const html = render("tracker", lang);
      expect(html).toContain('href="/"');
      expect(html).toContain(m["tracker.empty.body"]);
    });

    test("Less of this explains itself with no button", () => {
      const html = render("less", lang);
      expect(html).toContain(m["less.empty.body"]);
      expect(html).not.toMatch(/<button|<a /);
    });

    test("Settings is never empty", () => {
      const html = render("settings", lang);
      expect(html).toContain(m["settings.language"]);
      expect(html).toContain('aria-checked="true"');
    });
  });
}
