// The "Set aside says why" picture shows one job for each reason its fixture lists. A picture of a reason the app does not
// give would be a picture of nothing, so the fixture is held to the reasons the app gives for it.
import { afterEach, expect, test } from "bun:test";
import { createApi } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import type { InboxGroups } from "../server/db/index.ts";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { ASIDE_REASONS, ASIDE_VERDICTS, WANTS } from "../scripts/scenarios.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

async function groups(student: boolean | undefined): Promise<InboxGroups> {
  const { ws, cleanup } = fixtureWorkspace({ inbox: ASIDE_REASONS, titleVerdicts: ASIDE_VERDICTS, prefs: { ...WANTS, ...(student === undefined ? {} : { student }) } });
  const api = createApi(ws, fakeDeps());
  cleanups.push(cleanup, () => api.close());
  const res = await createApp({ api: api.routes }).request("/api/inbox/groups");
  return (await res.json()) as InboxGroups;
}

const whyOf = (g: InboxGroups) =>
  g.setAside.map((e) => [e.title, e.setAside?.kind === "off_target" ? e.setAside.why.code : e.setAside?.kind] as const);

test("a person who is not a student has the posting for students set aside beside the three other reasons", async () => {
  const { setAside, main, lower } = await groups(false);
  expect(whyOf({ setAside } as InboxGroups).map(([, code]) => code).sort()).toEqual(["judged_drop", "no_match", "other_field", "student_only"]);
  expect([...main, ...lower]).toHaveLength(0);
});

test("a person who is a student, or has not said, keeps the posting for students in the list", async () => {
  for (const student of [true, undefined]) {
    const out = await groups(student);
    expect(whyOf(out).map(([, code]) => code)).not.toContain("student_only");
  }
});
