// The "Set aside says why" picture shows one job for each reason its fixture lists. A picture of a reason the app does not
// give would be a picture of nothing, so the fixture is held to the reasons the app gives for it.
import { afterEach, expect, test } from "bun:test";
import { createApi } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import type { InboxGroups } from "../server/db/index.ts";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { ASIDE_REASONS, ASIDE_VERDICTS, WANTS } from "../scripts/scenarios.ts";
import { readGroups } from "./inbox_read.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

async function groups(student: boolean | undefined, maxYearsAsked: number | null = 3): Promise<InboxGroups> {
  const prefs = { ...WANTS, ...(student === undefined ? {} : { student }), ...(maxYearsAsked === null ? {} : { maxYearsAsked }) };
  const { ws, cleanup } = fixtureWorkspace({ inbox: ASIDE_REASONS, titleVerdicts: ASIDE_VERDICTS, prefs });
  const api = createApi(ws, fakeDeps());
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  return readGroups(async (path) => (await app.request(`/api${path}`)).json());
}

const whyOf = (g: InboxGroups) =>
  g.setAside.map((e) => [e.title, e.setAside?.kind === "off_target" ? e.setAside.why.code : e.setAside?.kind] as const);

test("a person who is not a student has the posting for students set aside beside the four other reasons", async () => {
  const { setAside, main, lower } = await groups(false);
  expect(whyOf({ setAside } as InboxGroups).map(([, code]) => code).sort()).toEqual(["judged_drop", "no_match", "other_field", "student_only", "years"]);
  expect([...main, ...lower]).toHaveLength(0);
});

test("a person who is a student, or has not said, keeps the posting for students in the list", async () => {
  for (const student of [true, undefined]) {
    const out = await groups(student);
    expect(whyOf(out).map(([, code]) => code)).not.toContain("student_only");
  }
});

test("with no limit on years, the posting that asks for eight is listed", async () => {
  const out = await groups(false, null);
  expect(whyOf(out).map(([, code]) => code)).not.toContain("years");
  expect([...out.main, ...out.lower].map((e) => e.title)).toEqual(["Lead Data Analyst"]);
});
