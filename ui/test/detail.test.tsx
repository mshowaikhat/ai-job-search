// The job pane's Translate and the Inbox's "Same job?" card, rendered to static markup in both languages, and the
// translate states they are drawn from.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { ScreenBody } from "../src/components/Screens.tsx";
import { DUPLICATES_KEY, INBOX_KEY, jobKey, RULES_KEY, translationKey, type DuplicatePair, type InboxJob, type Status, type TranslateOutcome } from "../src/lib/api.ts";
import { LangProvider } from "../src/lib/i18n.tsx";
import { translateView } from "../src/lib/translate.ts";
import { ar } from "../src/messages/ar.ts";
import { en } from "../src/messages/en.ts";

const ENGLISH = "About the role\nWe are looking for an analyst to join our data team in Riyadh.";
const ARABIC = "عن الدور\nنبحث عن محلل بيانات ينضم إلى فريق البيانات في الرياض.";

const job = (id: string, over: Partial<InboxJob> = {}): InboxJob => ({
  id, title: id, company: "Example Co", location: "Riyadh", remote: null, postedAt: null, firstSeen: new Date().toISOString(), url: `https://jobs.example.com/${id}`,
  salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: true, score: null, labels: [], ...over,
});
const STATUS: Status = {
  followedCompanies: 2, linkedin: false, newJobs: 3, freshJobs: 3, newSince: null, lessOfThis: { unreviewedSkips: 0, nudge: false, proposed: 0 },
  lastRun: { at: new Date().toISOString(), ok: true, okAt: new Date().toISOString() }, nextRun: null, refresh: null, activity: { phase: "idle" }, texts: null, schedule: { installed: null, nextRun: null, checkedAt: null, saving: false, error: null }, scoring: { chosen: true, waiting: 0, waitingText: 0, failed: 0, run: null },
};

// The Inbox with `jobs`, the first one's posting `posting`, its translation into the page's language if any, and the
// likely duplicates waiting.
function inbox(lang: "en" | "ar", jobs: InboxJob[], { posting, translated, pairs = [] }: { posting?: string; translated?: TranslateOutcome; pairs?: DuplicatePair[] } = {}) {
  const client = new QueryClient();
  client.setQueryData(INBOX_KEY, jobs);
  client.setQueryData(RULES_KEY, []);
  client.setQueryData(DUPLICATES_KEY, pairs);
  if (posting) client.setQueryData(jobKey(jobs[0]!.id), { ...jobs[0], description: posting });
  if (translated) client.setQueryData(translationKey(jobs[0]!.id, lang), translated);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <LangProvider initial={lang}>
        <ScreenBody id="inbox" status={STATUS} pending={false} failed={false} retry={() => {}} go={() => {}} />
      </LangProvider>
    </QueryClientProvider>,
  );
}

describe("translate states", () => {
  const base = { other: true, wanted: true, fetching: false, result: undefined, failed: false };
  test("a posting already in the page's language offers nothing", () => {
    expect(translateView({ ...base, other: false }).kind).toBe("same");
  });
  test("Translate is offered until pressed, and Show original goes back to it", () => {
    expect(translateView({ ...base, wanted: false }).kind).toBe("original");
    expect(translateView({ ...base, wanted: false, result: { outcome: "ok", lang: "en", text: "x", from: "cache" } }).kind).toBe("original");
  });
  test("pressed, it runs, then shows the translation, says no AI is chosen, or says why it failed", () => {
    expect(translateView({ ...base, fetching: true }).kind).toBe("running");
    expect(translateView({ ...base, result: { outcome: "ok", lang: "en", text: "Hello", from: "model" } })).toEqual({ kind: "translated", text: "Hello" });
    expect(translateView({ ...base, result: { outcome: "not_chosen" } }).kind).toBe("not_chosen");
    expect(translateView({ ...base, result: { outcome: "error", problem: "limit", error: "429" } })).toEqual({ kind: "failed", problem: "limit" });
    expect(translateView({ ...base, failed: true })).toEqual({ kind: "failed", problem: "failed" });
  });
  test("a second press while it runs still shows it running, even over an earlier failure", () => {
    expect(translateView({ ...base, fetching: true, result: { outcome: "error", problem: "failed", error: "x" } }).kind).toBe("running");
  });
});

for (const lang of ["en", "ar"] as const) {
  const m = { en, ar }[lang];
  describe(`job detail (${lang})`, () => {
    const other = lang === "en" ? ARABIC : ENGLISH;
    const own = lang === "en" ? ENGLISH : ARABIC;

    test("Translate is offered only for a posting in the other language, shown in its own language at dir=auto", () => {
      const html = inbox(lang, [job("a")], { posting: other });
      expect(html).toContain('data-action="translate"');
      expect(html).toContain(m["translate.action"]);
      expect(html).toMatch(new RegExp(`dir="auto" lang="${lang === "en" ? "ar" : "en"}" data-slot="posting-body"`));
      expect(inbox(lang, [job("a")], { posting: own })).not.toContain('data-action="translate"');
    });

    test("a job with no posting text offers no Translate", () => {
      expect(inbox(lang, [job("a")])).not.toContain('data-action="translate"');
    });
  });

  describe(`Same job? (${lang})`, () => {
    const pair = (a: InboxJob, b: InboxJob): DuplicatePair => ({
      id: `${a.id}|${b.id}`, keep: a.id,
      jobs: [a, b].map(({ id, title, company, location, url, postedAt, firstSeen }) => ({ id, title, company, location, url, source: "company:Example Co", postedAt, firstSeen, status: "new" })) as DuplicatePair["jobs"],
    });

    test("the question is one line folded into the row of the first of its two jobs, naming the other only by what differs, with one press for each answer", () => {
      const jobs = [job("Data Engineer"), job("Senior Data Analyst"), job("Senior Data Analyst (Riyadh)")];
      const html = inbox(lang, jobs, { pairs: [pair(jobs[2]!, jobs[1]!)] });
      expect(html.split('data-slot="same-job"').length - 1).toBe(1);
      // Inside the first job's row, after its own words.
      const row = html.slice(html.indexOf('data-job="Senior Data Analyst"'));
      const line = row.slice(row.indexOf('data-slot="same-job"'), row.indexOf("</li>"));
      expect(row.indexOf('data-slot="same-job"')).toBeGreaterThan(row.indexOf('data-slot="row-title"'));
      expect(row.indexOf('data-slot="same-job"')).toBeLessThan(row.indexOf("</li>"));
      // The other job's title differs, so the line names it; it never repeats the row's own facts as a second job.
      expect(line).toContain("Senior Data Analyst (Riyadh)");
      expect(line).not.toContain('data-slot="same-job-item"');
      expect(line).toContain(m["same.title"]);
      expect(line).toContain('data-action="same-job"');
      expect(line).toContain('data-action="different-jobs"');
      // The other job is held out of the list while the question waits.
      expect(html).not.toContain('data-job="Senior Data Analyst (Riyadh)"');
    });

    test("a pair with neither job in the Inbox heads the list", () => {
      const html = inbox(lang, [job("Data Engineer")], { pairs: [pair(job("Gone A"), job("Gone B"))] });
      expect(html.indexOf('data-slot="same-job"')).toBeLessThan(html.indexOf('data-job="Data Engineer"'));
    });

    test("no card without a pair waiting", () => {
      expect(inbox(lang, [job("a")])).not.toContain('data-slot="same-job"');
    });
  });
}
