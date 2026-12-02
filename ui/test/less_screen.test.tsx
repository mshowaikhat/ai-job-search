// The "Less of this" screen and its Inbox nudge, rendered in both languages, and the PLAN item 22 check run through
// the same API calls the screen makes: approving a rule never takes a job out of the Inbox.
import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { LessBody, LessNudge } from "../src/components/Less.tsx";
import { RULES_KEY, type InboxJob, type Rule, type Status } from "../src/lib/api.ts";
import { formatNumber, type Lang } from "../src/lib/format.ts";
import { LangProvider } from "../src/lib/i18n.tsx";
import { ar } from "../src/messages/ar.ts";
import { en } from "../src/messages/en.ts";
import { serveFixture } from "../scripts/fixture_workspace.ts";
import { SCENARIO_FIXTURES } from "../scripts/scenarios.ts";

const MESSAGES = { en, ar };

const status = (lessOfThis: Partial<Status["lessOfThis"]> = {}, scoring: Partial<Status["scoring"]> = {}): Status => ({
  followedCompanies: 2, linkedin: false, newJobs: 3, freshJobs: 3, newSince: null, lastRun: null, nextRun: null, refresh: null,
  lessOfThis: { unreviewedSkips: 0, nudge: false, proposed: 0, ...lessOfThis },
  activity: { phase: "idle" }, texts: null, schedule: { installed: null, nextRun: null, checkedAt: null, saving: false, error: null },
  scoring: { chosen: true, waiting: 0, waitingText: 0, failed: 0, run: null, ...scoring },
});

const rule = (id: number, state: Rule["state"], over: Partial<Rule> = {}): Rule => ({
  id, phrase: `Fewer roles ${id}`, match: { title: ["sales"] }, source: { jobIds: ["a", "b", "c"], reasons: ["role_type"] }, state, enabled: true,
  strength: "medium", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", ...over,
});

function wrap(lang: Lang, node: React.ReactNode, rules?: Rule[]) {
  const client = new QueryClient();
  if (rules) client.setQueryData(RULES_KEY, rules);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <LangProvider initial={lang}>{node}</LangProvider>
    </QueryClientProvider>,
  );
}
const screen = (lang: Lang, s: Status, rules: Rule[]) => wrap(lang, <LessBody status={s} pending={false} failed={false} retry={() => {}} />, rules);

for (const lang of ["en", "ar"] as const) {
  const m = MESSAGES[lang];
  describe(`Less of this (${lang})`, () => {
    test("with nothing passed on, the empty screen offers the Inbox as a button", () => {
      const html = screen(lang, status(), []);
      expect(html).toContain(m["less.empty.title"]);
      expect(html).toContain('href="/"');
      expect(html).toContain(m["less.empty.action"]);
    });

    test("with skips waiting, it offers to suggest rules, or to set up scoring when no AI is chosen, never a model", () => {
      const ready = screen(lang, status({ unreviewedSkips: 6, nudge: true }), []);
      expect(ready).toContain('data-action="propose"');
      expect(ready).toContain(m["less.suggest"]);
      const unchosen = screen(lang, status({ unreviewedSkips: 6, nudge: true }, { chosen: false }), []);
      expect(unchosen).toContain('data-action="choose-ai"');
      expect(unchosen).not.toContain('data-action="propose"');
      expect(unchosen).not.toMatch(/haiku|sonnet|opus/i);
    });

    test("rules to review come first, then rules in use with a switch and three strengths, and turned-down rules fold away", () => {
      const html = screen(lang, status(), [rule(5, "proposed"), rule(4, "approved", { enabled: false }), rule(3, "approved", { strength: "high" }), rule(2, "rejected")]);
      const at = (key: keyof typeof m) => html.indexOf(m[key]);
      expect(at("less.section.proposed")).toBeGreaterThan(0);
      expect(at("less.section.approved")).toBeGreaterThan(at("less.section.proposed"));
      expect(at("less.section.rejected")).toBeGreaterThan(at("less.section.approved"));
      expect(html.split(m["less.lead"]).length - 1).toBe(1);
      expect(html).toContain(m["less.source.few"].replace("{n}", formatNumber(3, lang)));
      expect(html.split('role="switch"').length - 1).toBe(2);
      for (const s of ["low", "medium", "high"] as const) expect(html).toContain(m[`less.strength.${s}`]);
      // A strength is a step, never a number of points.
      expect(html).not.toMatch(/\bpoints?\b|نقاط|نقطة/i);
      expect(html).not.toContain('data-rules="rejected"');
      expect(html).not.toContain("·");
    });
  });

  describe(`the Inbox nudge (${lang})`, () => {
    test("is due from five skips, with one button that suggests rules", () => {
      expect(wrap(lang, <LessNudge status={status({ unreviewedSkips: 4 })} />)).toBe("");
      const html = wrap(lang, <LessNudge status={status({ unreviewedSkips: 6, nudge: true })} />);
      expect(html).toContain('data-state="nudge"');
      expect(html.split("<button").length - 1).toBe(1);
    });

    test("stays quiet when the scoring line already offers to set up an AI", () => {
      expect(wrap(lang, <LessNudge status={status({ unreviewedSkips: 6, nudge: true }, { chosen: false, waiting: 4 })} />)).toBe("");
      expect(wrap(lang, <LessNudge status={status({ unreviewedSkips: 6, nudge: true }, { chosen: false, waiting: 0 })} />)).toContain('data-action="choose-ai"');
    });

    test("points to the rules to review once there are some", () => {
      const html = wrap(lang, <LessNudge status={status({ proposed: 2 })} />);
      expect(html).toContain('href="/less"');
    });
  });
}

const servers: { stop(): void }[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

// PLAN item 22's check, end to end: the screen's own calls approve a rule that covers every Inbox job at full strength.
test("approving a rule from the screen never hides a job: every Inbox job stays, only its score drops", async () => {
  const server = serveFixture(SCENARIO_FIXTURES.normal);
  servers.push(server);
  const call = async <T,>(path: string, init?: RequestInit) => (await (await fetch(`${server.base}/api${path}`, init)).json()) as T;
  const patch = (id: number, body: unknown) => call<Rule>(`/rules/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const before = await call<InboxJob[]>("/inbox");
  const newJobs = (await call<Status>("/status")).newJobs;
  const proposed = (await call<Rule[]>("/rules")).find((r) => r.state === "proposed")!;
  await patch(proposed.id, { phrase: "Fewer of everything", match: { title: ["a", "ا", "e"] }, state: "approved" });
  await patch(proposed.id, { strength: "high" });

  const after = await call<InboxJob[]>("/inbox");
  expect(after.map((j) => j.id).sort()).toEqual(before.map((j) => j.id).sort());
  expect((await call<Status>("/status")).newJobs).toBe(newJobs);
  const scoreOf = (list: InboxJob[], id: string) => list.find((j) => j.id === id)!.score?.score ?? null;
  const scored = before.filter((j) => j.score);
  expect(scored.length).toBeGreaterThan(0);
  for (const j of scored) expect(scoreOf(after, j.id)!).toBeLessThan(j.score!.score);
});
