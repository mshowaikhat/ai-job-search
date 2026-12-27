// Another program on the same jobs file, for elsewhere.test.ts: `bun test/other_program.ts <db>` runs each line it is
// sent as one step of a check, and answers "ok".
import { finishRun, finishScoreRun, open, startRun, startScoreRun } from "../server/db/index.ts";

const store = open(process.argv[2]!);
const ids = new Map<string, number>();
const ai = { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 5 } as const;
for await (const line of console) {
  const [verb, what = ""] = line.split(" ");
  if (verb === "read") ids.set(what, startRun(store, what));
  if (verb === "read-done") finishRun(store, ids.get(what)!, { outcome: "ok", fetched: 1, new: 0, merged: 1, hidden: 0 });
  if (verb === "ask") ids.set(what, startScoreRun(store, { purpose: what as "titles" | "score" | "careers", ...ai }));
  if (verb === "ask-done") finishScoreRun(store, ids.get(what)!, { outcome: "ok", scored: 5, durationMs: 1, usage: null });
  if (verb === "text") store.db.query("UPDATE jobs SET description = 'x', description_at = ?").run(new Date().toISOString());
  console.log("ok");
}
