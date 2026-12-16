// What shots.ts last saw of each shot, in ui/.shots/record.json (git-ignored with the shots), so a rerun shoots only the
// shots that failed or whose state the code has changed for since.
//
// A shot's fingerprint is the git tree it was shot from (the working tree, written as a tree). Whether a state has
// changed since is the same question shots.ts --changed asks of a branch (scripts/shots_needed.ts), asked of that tree
// and now.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export type Shot = { ok: boolean; tree: string; at: string };
// state -> variant (the shot's file name, such as 1280x720-neutral-light-en) -> its last shot.
export type ShotRecord = Record<string, Record<string, Shot>>;

export function readRecord(file: string): ShotRecord {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as ShotRecord;
  } catch {
    return {};
  }
}

export function writeRecord(file: string, record: ShotRecord) {
  writeFileSync(file, JSON.stringify(record, null, 1));
}

// The variants of each state still to shoot: every one that has no passing shot, or whose state the code changed for
// since its tree. `changedSince(tree)` names those states (it is asked once per tree). A state none of whose variants
// is left is `passed`.
export function toShoot(record: ShotRecord, states: string[], variants: string[], changedSince: (tree: string) => ReadonlySet<string>) {
  const since = new Map<string, ReadonlySet<string>>();
  const changed = (tree: string, state: string) => {
    if (!since.has(tree)) since.set(tree, changedSince(tree));
    return since.get(tree)!.has(state);
  };
  const shoot = new Map<string, string[]>();
  const passed: string[] = [];
  for (const state of states) {
    const left = variants.filter((v) => {
      const last = record[state]?.[v];
      return !last?.ok || changed(last.tree, state);
    });
    if (left.length) shoot.set(state, left);
    else passed.push(state);
  }
  return { shoot, passed };
}

// The states with a failed shot among `variants`.
export const failedStates = (record: ShotRecord, variants: string[]) =>
  Object.keys(record).filter((state) => variants.some((v) => record[state]![v]?.ok === false));
