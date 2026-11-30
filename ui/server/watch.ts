// Tells the UI server when one of the user's files changes, whoever wrote it:
// the server itself, a CLI script, /outcome, /scrape or a text editor.
import { watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Workspace } from "./workspace.ts";

export type Changed = "jobs" | "tracker" | "seen" | "companies" | "prefs";

// The tracker CSV and seen_jobs.json are upstream's, at the paths tools/ and
// scripts/tracker_write.ts use.
function watchedFiles(ws: Workspace): [string, Changed][] {
  return [
    [ws.db, "jobs"],
    [join(ws.repo, "job_search_tracker.csv"), "tracker"],
    [join(ws.repo, "job_scraper", "seen_jobs.json"), "seen"],
    [ws.companies, "companies"],
    [ws.prefs, "prefs"],
  ];
}

const RETRY_MS = 1000;
// Writers replace a file in several steps (temp file, rename; DB and journal),
// so changes this close together are reported once.
const SETTLE_MS = 25;

// Watches each file's folder rather than the file, because atomic writers
// replace the file and a watch on the old one goes quiet. A folder that does
// not exist yet (job_scraper/ before the first /scrape) is waited for. The DB
// counts its journal.
export function watchWorkspace(ws: Workspace, onChange: (what: Changed[]) => void): () => void {
  const byDir = new Map<string, Map<string, Changed>>();
  for (const [path, what] of watchedFiles(ws)) {
    const names = byDir.get(dirname(path)) ?? new Map<string, Changed>();
    names.set(basename(path).toLowerCase(), what);
    byDir.set(dirname(path), names);
  }

  const pending = new Set<Changed>();
  let timer: Timer | null = null;
  const report = (what: Changed) => {
    pending.add(what);
    timer ??= setTimeout(() => {
      timer = null;
      const batch = [...pending];
      pending.clear();
      onChange(batch);
    }, SETTLE_MS);
  };

  const watchers: FSWatcher[] = [];
  const retries: Timer[] = [];
  let closed = false;
  // Until the folder exists, its parent says when it appears, and a timer
  // covers a parent that is missing too.
  const waitForDir = (dir: string, names: Map<string, Changed>) => {
    let done = false;
    let parent: FSWatcher | null = null;
    const again = () => {
      if (done) return;
      done = true;
      parent?.close();
      clearTimeout(timer);
      start(dir, names, true);
    };
    try {
      parent = watch(dirname(dir), (_event, file) => {
        if (file?.toString().toLowerCase() === basename(dir).toLowerCase()) again();
      });
      parent.on("error", () => parent?.close());
      watchers.push(parent);
    } catch {
      parent = null;
    }
    const timer = setTimeout(again, RETRY_MS);
    retries.push(timer);
  };
  const start = (dir: string, names: Map<string, Changed>, late = false) => {
    if (closed) return;
    try {
      const w = watch(dir, (_event, file) => {
        const name = file?.toString().toLowerCase();
        if (!name) return;
        for (const [target, what] of names) {
          if (name === target || (what === "jobs" && name.startsWith(target + "-"))) report(what);
        }
      });
      // The folder was removed.
      w.on("error", () => {
        w.close();
        waitForDir(dir, names);
      });
      watchers.push(w);
      // Whatever was written while the folder was unwatched counts as a change.
      if (late) for (const what of new Set(names.values())) report(what);
    } catch {
      waitForDir(dir, names);
    }
  };
  for (const [dir, names] of byDir) start(dir, names);

  return () => {
    closed = true;
    for (const w of watchers) w.close();
    for (const r of retries) clearTimeout(r);
    if (timer) clearTimeout(timer);
  };
}
