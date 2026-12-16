// Which states a change needs shot (scripts/shots_needed.ts), and which shots a rerun skips (scripts/shots_record.ts).
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { STATE_INFO } from "../scripts/shots.ts";
import { alternatives, editedTree, gitTree, needed, neededByFiles, repoRoot, SCREEN_ENTRY } from "../scripts/shots_needed.ts";
import { failedStates, toShoot, type ShotRecord } from "../scripts/shots_record.ts";

const root = repoRoot(resolve(import.meta.dir, ".."));
const tree = gitTree(root, "HEAD");
const ALL = STATE_INFO.map((s) => s.name).sort();
const on = (screen: string) => STATE_INFO.filter((s) => s.screens.includes(screen)).map((s) => s.name).sort();
const byFiles = (...paths: string[]) => [...neededByFiles(tree, STATE_INFO, paths).states.keys()].sort();
const edit = (path: string, change: (text: string) => string) => {
  const text = tree.read(path)!;
  const changed = change(text);
  expect(changed === text).toBe(false);
  const r = needed(tree, editedTree(tree, { [path]: changed }), STATE_INFO);
  return { all: r.all, states: [...r.states.keys()].sort() };
};

describe("a file reaches the states that show it", () => {
  test("a leaf component of one screen reaches that screen's states only", () => {
    expect(byFiles("ui/src/tracker/Empty.tsx")).toEqual(on("tracker"));
    // The calendar is the Tracker's, and Settings shows it for a pause.
    expect(byFiles("ui/src/tracker/DayPicker.tsx")).toEqual([...new Set([...on("tracker"), ...on("settings")])].sort());
    expect(byFiles("ui/src/settings/model.ts")).toEqual(on("settings"));
  });

  test("a file every screen loads reaches every state", () => {
    expect(byFiles("ui/src/shell/Bar.tsx")).toEqual(ALL);
    expect(byFiles("ui/src/main.tsx")).toEqual(ALL);
    expect(byFiles("ui/index.html")).toEqual(ALL);
    // A font, through the rule that loads it.
    expect(byFiles("ui/src/fonts/geist-latin-wght-normal.woff2")).toEqual(ALL);
  });

  test("the server, the tests and the planner reach none", () => {
    expect(byFiles("ui/server/api.ts", "ui/test/api.test.ts", "ui/scripts/shots_needed.ts", "ui/scripts/refresh.ts")).toEqual([]);
  });

  test("the checks a shot runs on the page reach none: they draw nothing", () => {
    expect(byFiles("ui/scripts/overflow.ts", "ui/scripts/shift.ts")).toEqual([]);
  });

  // Licences, notes, types, and the scenery's own preview page (art-preview.html, the one user of scenes.ts's values)
  // are drawn by no state.
  const DRAWN_BY_NONE = new Set(["ui/src/DESIGN_NOTES.md", "ui/src/vite-env.d.ts", "ui/src/art/preview.ts", "ui/src/art/scenes.ts", "ui/src/fonts/OFL.txt", "ui/src/fonts/Geist-OFL.txt", "ui/src/fonts/Phosphor-MIT.txt"]);
  test("every file under ui/src reaches at least one state", () => {
    const none = [...tree.blobs.keys()].filter((p) => p.startsWith("ui/src/") && !DRAWN_BY_NONE.has(p) && !byFiles(p).length);
    expect(none).toEqual([]);
  });

  test("each screen's entry is what App renders", () => {
    const app = tree.read("ui/src/App.tsx")!;
    for (const path of Object.values(SCREEN_ENTRY)) expect(app).toContain(`from "./${path.replace("ui/src/", "")}"`);
  });
});

describe("a change reaches what it changed", () => {
  test("a message used on one screen reaches that screen's states", () => {
    const r = edit("ui/src/messages/en/settings.ts", (t) => t.replace('"Telegram channels"', '"Telegram channels to read"'));
    expect(r.all).toBeUndefined();
    expect(r.states).toEqual(on("settings"));
  });

  test("a comment, or a type, reaches nothing", () => {
    expect(edit("ui/src/shell/Bar.tsx", (t) => `// a note\n${t}`).states).toEqual([]);
    expect(edit("ui/src/lib/api.ts", (t) => t.replace("export type AsideFilter = {", "export type AsideFilter = { spare?: string;")).states).toEqual([]);
  });

  test("one state's entry in shots.ts reaches that state only", () => {
    const r = edit("ui/scripts/shots.ts", (t) => t.replace('"settings-time": { kind: "prefs"', '"settings-time": { kind: "prefs", fresh: true'));
    expect(r.states).toEqual(["settings-time"]);
  });

  test("a made-up user's entry in scenarios.ts reaches the states of its kind", () => {
    const r = edit("ui/scripts/scenarios.ts", (t) => t.replace("companiesHeld: HELD,", "companiesHeld: { ...HELD, suggestedHoursAgo: 5 },"));
    expect(r.states).toEqual(STATE_INFO.filter((s) => s.kind === "companiesHeld").map((s) => s.name).sort());
  });

  test("a CSS rule reaches the screens whose code names its classes", () => {
    const r = edit("ui/src/styles/sheet.css", (t) => t.replace(/(\.tg-item\s*\{)/, "$1\n    outline: 0;"));
    expect(r.all).toBeUndefined();
    expect(r.states).toEqual(on("settings"));
  });
});

// The screenshot tool's own machinery (how a shot is taken, planned or recorded) changes no screen: its tests prove it.
// What a state shows or does (its entry, the helpers its steps call, a made-up user, the fixture) still reaches it.
describe("a change to how shots are taken reaches no state", () => {
  const SHOTS = "ui/scripts/shots.ts";
  const machinery = (t: string) => t.replace("const STEP_TIMEOUT_MS = 10_000;", "const STEP_TIMEOUT_MS = 12_000;");
  const steps = (t: string) => t.replace(`waitFor("document.querySelector('.select-item')")] },`, `waitFor("document.querySelector('.select-item')"), pause(100)] },`);
  const plan = (edits: Record<string, string>) => {
    const r = needed(tree, editedTree(tree, edits), STATE_INFO);
    return { all: r.all, states: [...r.states.keys()].sort(), exempt: r.exempt };
  };

  test("the runner's machinery alone reaches none, and the plan names what it exempted", () => {
    const r = plan({ [SHOTS]: machinery(tree.read(SHOTS)!) });
    expect(r.all).toBeUndefined();
    expect(r.states).toEqual([]);
    expect(r.exempt).toEqual([`${SHOTS} (const STEP_TIMEOUT_MS)`]);
  });

  test("the shift observer alone reaches none", () => {
    const r = plan({ "ui/scripts/shift.ts": tree.read("ui/scripts/shift.ts")!.replace("const INPUT_MS = 500;", "const INPUT_MS = 600;") });
    expect(r.states).toEqual([]);
    expect(r.exempt).toEqual(["ui/scripts/shift.ts (const INPUT_MS)"]);
  });

  test("a state's steps changed reach that state", () => {
    const r = plan({ [SHOTS]: steps(tree.read(SHOTS)!) });
    expect(r.states).toEqual(["settings-time"]);
    expect(r.exempt).toEqual([]);
  });

  test("machinery and one state's steps in one change reach that state only", () => {
    const r = plan({ [SHOTS]: steps(machinery(tree.read(SHOTS)!)) });
    expect(r.all).toBeUndefined();
    expect(r.states).toEqual(["settings-time"]);
    expect(r.exempt).toEqual([`${SHOTS} (const STEP_TIMEOUT_MS)`]);
  });

  test("a helper the states' steps call reaches the states that call it, and is not exempt", () => {
    const r = plan({ [SHOTS]: tree.read(SHOTS)!.replace(".querySelector('.row-btn').click()`);", ".querySelector('.row-btn')?.click()`);") });
    expect(r.exempt).toEqual([]);
    expect(r.states).toContain("tracker-applying");
    expect(r.states).toContain("inbox-telegram");
    expect(r.states).not.toContain("settings-time");
  });

  test("the code that serves a made-up user cannot be told from what it shows, so it reaches every state", () => {
    const r = plan({ "ui/scripts/scenarios.ts": tree.read("ui/scripts/scenarios.ts")!.replace("export function serveShot(kind: ShotKind, lang: Lang, dist: string) {", "export function serveShot(kind: ShotKind, lang: Lang, dist: string) {\n  void 0;") });
    expect(r.all).toBeDefined();
    expect(r.exempt).toEqual([]);
  });
});

test("a selector's alternatives are the classes each must carry", () => {
  expect(alternatives(":is(.inbox, .tracker) > :is(.list, .pane)")).toEqual([["inbox", "list"], ["inbox", "pane"], ["tracker", "list"], ["tracker", "pane"]]);
  expect(alternatives(".row:not(.done) [data-action=save]")).toEqual([["row"]]);
  expect(alternatives("[data-row=telegram]")).toEqual([["telegram"]]);
  expect(alternatives(":root")).toEqual([[]]);
});

describe("the record skips what passed and has not changed", () => {
  const record: ShotRecord = {
    inbox: { a: { ok: true, tree: "t1", at: "" }, b: { ok: true, tree: "t1", at: "" } },
    tracker: { a: { ok: true, tree: "t1", at: "" }, b: { ok: false, tree: "t1", at: "" } },
    settings: { a: { ok: true, tree: "t0", at: "" }, b: { ok: true, tree: "t1", at: "" } },
  };
  // Since t0 the code changed for settings; since t1, for nothing.
  const since = (t: string) => new Set(t === "t0" ? ["settings"] : []);

  test("a passed state whose fingerprint has not changed is skipped", () => {
    expect(toShoot(record, ["inbox"], ["a", "b"], since)).toEqual({ shoot: new Map(), passed: ["inbox"] });
  });

  test("a failed shot, a changed one and one never taken are shot", () => {
    const { shoot, passed } = toShoot(record, ["tracker", "settings", "companies"], ["a", "b"], since);
    expect(passed).toEqual([]);
    expect([...shoot]).toEqual([["tracker", ["b"]], ["settings", ["a"]], ["companies", ["a", "b"]]]);
  });

  test("--failed names the states with a failed shot", () => {
    expect(failedStates(record, ["a", "b"])).toEqual(["tracker"]);
    expect(failedStates(record, ["a"])).toEqual([]);
  });
});
