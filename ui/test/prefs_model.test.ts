// The Preferences and Settings screens' rules as a person meets them: which choices show as on, what a press stores,
// how a rule and a change read in each language, what "How often" shows, and what the page shows while a save is on
// its way.
import { describe, expect, test } from "bun:test";
import type { Filters, SettingsView } from "../src/lib/api.ts";
import type { Lang } from "../src/lib/format.ts";
import { counted, message, type Vars } from "../src/lib/i18n.tsx";
import { withWaiting } from "../src/lib/settings.ts";
import type { MessageKey } from "../src/messages/index.ts";
import { before, movedWords, optionKey, ruleWords, shown, toggled, whatWords } from "../src/prefs/model.ts";
import { costWords, firstPauseEnd, pauseEnd, PAUSES, perCheckOf, scheduleChoice, timeChoices, updateLines, withSchedule } from "../src/settings/model.ts";

const words = (lang: Lang) => ({
  lang,
  t: (key: MessageKey, vars?: Vars) => message(lang, key, vars),
  count: (key: MessageKey, n: number, vars?: Vars) => counted(lang, key, n, vars),
});
const en = words("en");
const ar = words("ar");

describe("fixed choices", () => {
  const all = ["onsite", "hybrid", "remote"] as const;

  test("a stored empty list is every choice, so every box shows as on", () => {
    expect(shown([], all)).toEqual(all);
    expect(shown(["hybrid"], all)).toEqual(["hybrid"]);
  });

  test("a press stores the choices in their fixed order, and all of them as the empty list", () => {
    expect(toggled([], all, "remote")).toEqual(["onsite", "hybrid"]);
    expect(toggled(["remote", "onsite"], all, "remote")).toEqual(["onsite"]);
    expect(toggled(["onsite", "hybrid"], all, "remote")).toEqual([]);
    expect(toggled(["remote"], all, "onsite")).toEqual(["onsite", "remote"]);
  });

  test("the last choice left cannot be switched off", () => {
    expect(toggled(["hybrid"], all, "hybrid")).toBeNull();
  });
});

describe("words", () => {
  test("a rule reads from what it matches, in the page's language, with title words quoted", () => {
    expect(ruleWords({ title: ["sales", "مبيعات"] }, en)).toBe("Title has “sales” or “مبيعات”");
    expect(ruleWords({ company: ["Example Co"], location: ["Jeddah"] }, en)).toBe("Company is Example Co and place is Jeddah");
    expect(ruleWords({ title: ["sales"] }, ar)).toContain("«sales»");
    expect(ruleWords({}, en)).toBe("");
  });

  test("a change that sets aside reads as the jobs it covers, and one that brings back as what to do", () => {
    expect(whatWords({ kind: "title", term: "Marketing" }, en)).toBe("Titles with “Marketing”");
    expect(whatWords({ kind: "company", name: "Example Co" }, en)).toBe("Jobs from Example Co");
    expect(whatWords({ kind: "type", type: "contract", on: false }, en)).toBe("Contract jobs");
    expect(whatWords({ kind: "mode", mode: "remote", on: true }, en)).toBe("Show remote jobs");
    expect(whatWords({ kind: "stage", stage: "senior", on: true }, en)).toBe("Show senior and manager jobs");
    expect(whatWords({ kind: "addPlace", place: "Dammam" }, en)).toBe("Add Dammam to your places");
    expect(whatWords({ kind: "keepWord", term: "sales" }, en)).toBe("Stop leaving out “sales”");
  });

  test("what a change did is said with its numbers, and not at all when no job moved", () => {
    expect(movedWords({ aside: 1, back: 0 }, en)).toBe("1 job set aside");
    expect(movedWords({ aside: 12, back: 0 }, en)).toBe("12 jobs set aside");
    expect(movedWords({ aside: 0, back: 3 }, en)).toBe("3 jobs back in your list");
    expect(movedWords({ aside: 2, back: 3 }, en)).toBe("2 set aside, 3 back in your list");
    expect(movedWords({ aside: 0, back: 0 }, en)).toBeNull();
    // Arabic keeps Western digits.
    expect(movedWords({ aside: 12, back: 0 }, ar)).toMatch(/12/);
  });

  test("Undo sends back only the fields a change wrote, as they were", () => {
    const filters = { salaryMin: 9000, places: ["Riyadh"], workModes: ["onsite"], roles: ["Data Analyst"] } as Filters;
    expect(before(filters, { places: ["Riyadh", "Jeddah"] })).toEqual({ places: ["Riyadh"] });
    expect(before(filters, { salaryMin: null, workModes: [] })).toEqual({ salaryMin: 9000, workModes: ["onsite"] });
  });

  test("an offered change is found again by what it is, and a rule by its id whatever it matches now", () => {
    expect(optionKey({ what: { kind: "company", name: "Example Co" } })).toBe(optionKey({ what: { kind: "company", name: "Example Co" } }));
    expect(optionKey({ what: { kind: "company", name: "Example Co" } })).not.toBe(optionKey({ what: { kind: "place", place: "Example Co" } }));
    const rule = { id: 7, match: { title: ["sales"] } } as never;
    expect(optionKey({ what: { kind: "ruleOff", rule } })).toBe("ruleOff:7");
  });
});

describe("how often", () => {
  type Schedule = SettingsView["schedule"];
  const schedule = { cadence: "weekdays", time: "18:00", notify: true } as Schedule;

  test("a file that says on or off is believed; an older file follows this computer's own schedule", () => {
    expect(scheduleChoice({ ...schedule, enabled: false }, true)).toBe("off");
    expect(scheduleChoice({ ...schedule, enabled: true }, false)).toBe("weekdays");
    expect(scheduleChoice(schedule, true)).toBe("weekdays");
    expect(scheduleChoice(schedule, false)).toBe("off");
    // Until this computer's schedule has been read, nothing is shown as chosen.
    expect(scheduleChoice(schedule, null)).toBeNull();
  });

  test("a pause ends on the day checks start again: a week, two weeks, or the same date next month, and never before tomorrow", () => {
    const now = new Date(2026, 11, 2, 21, 30);
    expect(PAUSES.map((p) => pauseEnd(p, now))).toEqual(["2026-12-09", "2026-12-16", "2027-01-02"]);
    // The 31st has no twin in February: the month ends the pause on its last day.
    expect(pauseEnd("month", new Date(2027, 0, 31))).toBe("2027-02-28");
    expect(firstPauseEnd(now)).toBe("2026-12-03");
    expect(firstPauseEnd(new Date(2026, 11, 31))).toBe("2027-01-01");
  });

  test("the times offered are every half hour, and a time written by hand keeps its place among them", () => {
    const grid = timeChoices("18:00");
    expect([grid.length, grid[0], grid[1], grid.at(-1)]).toEqual([48, "00:00", "00:30", "23:30"]);
    const own = timeChoices("06:45");
    expect([own.length, own.slice(13, 16)]).toEqual([49, ["06:30", "06:45", "07:00"]]);
  });

  test("off keeps the rhythm, the time and the notice for when it is turned on again", () => {
    const off = withSchedule({ ...schedule, cadence: "weekly" }, "off");
    expect(off).toEqual({ cadence: "weekly", time: "18:00", notify: true, enabled: false } as Schedule);
    expect(withSchedule(off, "daily")).toEqual({ cadence: "daily", time: "18:00", notify: true, enabled: true } as Schedule);
  });

  test("a look scores 24 jobs at most until the person sets a number", () => {
    expect(perCheckOf(null)).toBe(24);
    expect(perCheckOf({ runtime: "claude", model: "sonnet", effort: null, perCheck: 60 } as SettingsView["scoring"])).toBe(60);
  });
});

describe("while a save is on its way", () => {
  const stored = { browser: "headless", linkedin: false } as SettingsView;

  test("the page shows the stored settings with every waiting change over them, in the order they were made", () => {
    const visible = (s: SettingsView): SettingsView => ({ ...s, browser: "visible" });
    const linkedin = (s: SettingsView): SettingsView => ({ ...s, linkedin: true });
    expect(withWaiting(stored, [])).toBe(stored);
    expect(withWaiting(stored, [visible, linkedin])).toMatchObject({ browser: "visible", linkedin: true });
    // A refetch that still holds the old value lands under the waiting change, so the control does not go back.
    expect(withWaiting({ ...stored, linkedin: true }, [visible])).toMatchObject({ browser: "visible", linkedin: true });
  });
});

describe("the cost line", () => {
  test("says the total and a job's share, with a third decimal when a job costs less than ten cents", () => {
    expect(costWords({ days: 7, usd: 0.42, scored: 12 })).toEqual({ key: "settings.auto.cost", vars: { total: "$0.42", days: 7, each: "$0.035" } });
    expect(costWords({ days: 7, usd: 30, scored: 2 })).toEqual({ key: "settings.auto.cost", vars: { total: "$30.00", days: 7, each: "$15.00" } });
  });

  test("says only the total when no job was scored, and that nothing was reported when there is no cost", () => {
    expect(costWords({ days: 7, usd: 0.1, scored: 0 })).toEqual({ key: "settings.auto.costTotal", vars: { total: "$0.10", days: 7 } });
    expect(costWords(null)).toEqual({ key: "settings.auto.costNone" });
  });
});

describe("a newer version", () => {
  const found = { state: "newer", behind: 3, tag: null, title: "Hold student-only postings", changes: ["Hold student-only postings", "Say why a job was set aside", "A third"], localChanges: false } as const;

  test("is named by its release tag and title when it has one", () => {
    expect(updateLines({ ...found, changes: [...found.changes], tag: "v1.1" })).toEqual(["v1.1 Hold student-only postings"]);
  });

  test("is told by what changed, two lines at most, when the project has no release", () => {
    expect(updateLines({ ...found, changes: [...found.changes] })).toEqual(["Hold student-only postings", "Say why a job was set aside"]);
  });
});
