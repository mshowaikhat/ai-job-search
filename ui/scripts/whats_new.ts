// bun scripts/whats_new.ts [--json] [--all] [--lang en|ar] [--answer <id>=yes|later|never]... [--seen <version|current>] [--fresh] [--root <dir>]
//
// After an update: lists the new features worth asking this user about, from ui/scripts/whats_new.json and the user's
// own settings. It reads the version the user last saw from profile/whats_new.json (none means before every entry), takes
// the entries newer than it up to the current release, and keeps those whose condition holds now, that no newer entry
// supersedes and that the user did not refuse. At most five come back, lowest rank first, with a count of the rest.
// It also prints one line for each release skipped and the link to it. It changes nothing except that state file, and
// that only when no question comes back: it then saves the current version as seen, since nothing waits for an answer.
//
//   --answer <id>=yes|later|never  records the answer. A "later" is asked again at the next update, a "never" never.
//   --seen <version>               saves the version as seen. "current" is the release this copy belongs to. Questions that
//                                  applied and got no answer (past the cap of five, or skipped) are kept as "later".
//   --fresh                        with --seen, for a fresh install: nothing older is kept to ask about
//   --all                          lists every question, not five
//   --lang en|ar                   the language of the text output (default: the language /setup saved, else en)
//   --json                         prints the result as JSON
//
// With --answer or --seen it records and lists nothing else.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { markerPath, readMarker } from "../server/setup_marker.ts";
import {
  ANSWERS, answer, carryOver, isVersion, loadFacts, loadManifest, loadState, MANIFEST_PATH, markSeen, saveState, statePath, whatsNew, type Answer, type WhatsNew,
} from "../server/whats_new.ts";
import { workspace, type Workspace } from "../server/workspace.ts";

export interface Cli {
  json?: boolean;
  all?: boolean;
  lang?: "en" | "ar";
  answer?: string[];
  seen?: string;
  fresh?: boolean;
}

function render(found: WhatsNew, lang: "en" | "ar"): string {
  const lines: string[] = [];
  if (found.releases.length) {
    lines.push(lang === "ar" ? `الإصدارات منذ ${found.seen ?? "البداية"}:` : `Releases since ${found.seen ?? "the start"}:`);
    for (const r of found.releases) lines.push(`  ${r.version}: ${r.summary[lang]} ${r.url}`);
  }
  if (!found.questions.length) lines.push(lang === "ar" ? "لا ميزة جديدة تخصك لتُسأل عنها." : "No new feature to ask about.");
  else {
    lines.push(lang === "ar" ? "أسئلة عن الميزات الجديدة:" : "Questions about new features:");
    found.questions.forEach((q, i) => lines.push(`  ${i + 1}. [${q.id}] ${q.ask[lang]}`, `     apply: ${q.apply}`));
    if (found.more) lines.push(`  ${found.more} more. Run with --all to list them.`);
  }
  return lines.join("\n");
}

// Runs one invocation against a user's workspace and returns what to print and the exit code.
export function cli(args: Cli, ws: Workspace, manifestPath = MANIFEST_PATH): { out: string; code: number } {
  const loaded = loadManifest(manifestPath);
  if (!loaded.ok) return { out: `whats_new.json has problems:\n${loaded.errors.map((e) => `  ${e}`).join("\n")}`, code: 1 };
  const { manifest } = loaded;
  const path = statePath(ws);
  let state = loadState(path);
  const recorded: string[] = [];
  const ids = new Set(manifest.entries.map((e) => e.id));
  for (const a of args.answer ?? []) {
    const [id, to] = a.split("=");
    if (!id || !ANSWERS.includes(to as Answer)) return { out: `--answer takes <id>=yes|later|never, got ${a}`, code: 1 };
    if (!ids.has(id)) return { out: `--answer: ${id} is not an entry (entries: ${[...ids].join(", ")})`, code: 1 };
    state = answer(state, id, to as Answer);
    recorded.push(`Recorded ${id}: ${to}.`);
  }
  if (args.seen !== undefined) {
    const version = args.seen === "current" ? manifest.current : args.seen;
    if (!isVersion(version)) return { out: `--seen takes a version such as 1.2.0, or current, got ${args.seen}`, code: 1 };
    if (!args.fresh) state = carryOver(manifest, state, loadFacts(ws));
    state = markSeen(state, version);
    recorded.push(`Saved ${state.seen} as the version you have seen.`);
  }
  if (recorded.length) {
    saveState(path, state);
    return { out: args.json ? JSON.stringify({ recorded, state }, null, 2) : recorded.join("\n"), code: 0 };
  }
  const found = whatsNew(manifest, state, loadFacts(ws), { all: args.all });
  // A list with no question is the end of the update's steps: nothing waits for an answer, so the version is saved here,
  // or the next update lists these releases again.
  if (!found.questions.length && state.seen !== manifest.current) saveState(path, markSeen(state, manifest.current));
  if (args.json) return { out: JSON.stringify(found, null, 2), code: 0 };
  return { out: render(found, args.lang ?? readMarker(markerPath(ws))?.language ?? "en"), code: 0 };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      json: { type: "boolean", default: false }, all: { type: "boolean", default: false }, lang: { type: "string" },
      answer: { type: "string", multiple: true, default: [] }, seen: { type: "string" }, fresh: { type: "boolean", default: false }, root: { type: "string" },
    },
  });
  if (values.lang !== undefined && values.lang !== "en" && values.lang !== "ar") {
    console.error("--lang takes en or ar");
    process.exit(1);
  }
  const ws = workspace(values.root ? resolve(values.root) : undefined);
  const { out, code } = cli({ json: values.json, all: values.all, lang: values.lang, answer: values.answer, seen: values.seen, fresh: values.fresh }, ws);
  console[code ? "error" : "log"](out);
  process.exit(code);
}
