// Which followed companies a full check reads. A check the person starts reads every company: they chose to wait. A
// scheduled check, which nobody waits on, keeps within minutes at 100 or 200 followed companies and still leaves none
// waiting forever: every company in the light lane is read on every check, since a reader costs about ten seconds, and
// the browser lane, where a company may hold a hidden browser for its whole minute, reads the companies checked longest
// ago first, a never-checked one before all, until their expected time fills the lane for PRESS_TARGET_MS; the rest wait
// for a later check. Either kind of check holds back a company whose last two checks failed until a day has passed since
// the last, so a site that is down does not spend a minute of every check (a read that ran out of time is not a failure
// here: db checkRecord).
//
// No company waits forever. A browser company costs at most its time limit (run.ts COMPANY_CAP_MS, a minute), so a
// scheduled check takes at least AT_ONCE.browser × PRESS_TARGET_MS / COMPANY_CAP_MS = 15 of them, oldest first, and one
// never checked goes before every one that was. With B companies in the browser lane, each is checked within ⌈B / 15⌉
// scheduled checks; one held back for failing joins that queue a day after its last failure, by then among the oldest.
import type { CheckRecord, Hold } from "./db/index.ts";
import { AT_ONCE, type Source } from "./refresh.ts";

// What a scheduled check aims to stay within. At 200 followed companies the light lane's 120 readers take about 200 s six
// at a time (refresh.ts AT_ONCE); five minutes lets the browser lane end about when they do, and is 15 browser companies
// at their worst.
export const PRESS_TARGET_MS = 5 * 60_000;
// "Once a day" for a company that keeps failing: a check that runs at the same time each day starts a few minutes earlier
// or later, so a gap a little short of a day still lets the next day's check take it, and no check sooner.
export const FAILING_GAP_MS = 20 * 3_600_000;

export type PressPlan<S> = { check: S[]; held: { source: string; why: Hold }[] };

// `record` gives what the store knows of a source's last checks (db checkRecord). `scheduled` is a check nobody started
// by hand: only it leaves browser companies for a later check. The sources to check keep their order.
export function planPress<S extends Pick<Source, "name" | "lane" | "capMs">>(
  sources: readonly S[], record: (source: string) => CheckRecord, now: Date, { scheduled = false }: { scheduled?: boolean } = {},
): PressPlan<S> {
  const held = new Map<string, Hold>();
  const failing = (r: CheckRecord) => r.failedTwice && r.lastAt !== null && now.getTime() - Date.parse(r.lastAt) < FAILING_GAP_MS;
  const browser: { source: S; record: CheckRecord }[] = [];
  for (const source of sources) {
    if (!source.lane) continue;
    const r = record(source.name);
    if (failing(r)) held.set(source.name, "failing");
    else if (source.lane.kind === "browser") browser.push({ source, record: r });
  }
  if (scheduled) {
    // Oldest first, never checked before all; equal times keep the list's order.
    browser.sort((a, b) => (a.record.lastAt ?? "").localeCompare(b.record.lastAt ?? ""));
    const budget = AT_ONCE.browser * PRESS_TARGET_MS;
    let spent = 0;
    for (const [i, { source, record: r }] of browser.entries()) {
      const cap = source.capMs ?? PRESS_TARGET_MS;
      const cost = Math.min(r.lastMs ?? cap, cap);
      // The oldest is always taken, whatever it costs.
      if (i > 0 && spent + cost > budget) {
        for (const later of browser.slice(i)) held.set(later.source.name, "later");
        break;
      }
      spent += cost;
    }
  }
  return { check: sources.filter((s) => !held.has(s.name)), held: [...held].map(([source, why]) => ({ source, why })) };
}
