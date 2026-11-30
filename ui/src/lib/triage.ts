// The Inbox's triage rules, free of React and the DOM so tests can hold them: what a key does, where a swipe lands,
// and how a list of jobs splits into the latest check's and the rest.
import type { InboxJob } from "./api.ts";

export type Triage = "save" | "skip";
export type KeyAction = Triage | "next" | "previous" | "open";

// Physical keys, so an Arabic keyboard layout triages the same as a Latin one. None is advertised (DESIGN §5).
const KEYS: Record<string, KeyAction> = {
  KeyJ: "next",
  ArrowDown: "next",
  KeyK: "previous",
  ArrowUp: "previous",
  KeyS: "save",
  KeyX: "skip",
  Enter: "open",
};

type KeyLike = { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; target: EventTarget | null };

// What a key press asks of the Inbox, or null when it is not a triage key or belongs to something else: a field, a
// control that handles its own keys, or a dialog.
export function keyAction(e: KeyLike): KeyAction | null {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  const action = KEYS[e.code];
  if (!action) return null;
  const el = e.target && "closest" in e.target ? (e.target as Element) : null;
  if (el?.closest("input, textarea, select, [contenteditable=''], [contenteditable=true], [role=dialog], [role=menu], [role=separator]")) return null;
  // Enter on a button or link already presses it.
  if (action === "open" && el?.closest("a[href], button")) return null;
  return action;
}

// A swipe's outcome. `dx` is the travel in px and `vx` the release speed in px/ms, both physical (positive is
// rightward); `dir` turns them into reading direction, where save is toward the inline end. It lands past 40% of the
// row's width, or with a flick in one direction that already travelled a little.
export function swipeOutcome(dx: number, vx: number, width: number, dir: "ltr" | "rtl"): Triage | null {
  const sign = dir === "rtl" ? -1 : 1;
  const travel = dx * sign;
  const speed = vx * sign;
  const flick = Math.abs(speed) > 0.5 && Math.abs(travel) > 24 && Math.sign(speed) === Math.sign(travel);
  if (Math.abs(travel) < width * 0.4 && !flick) return null;
  return travel > 0 ? "save" : "skip";
}

// Past the row's edge a drag moves a fifth as far: there is nothing further, and it says so.
export function rubberBand(dx: number, limit: number): number {
  const over = Math.abs(dx) - limit;
  return over <= 0 ? dx : Math.sign(dx) * (limit + over * 0.2);
}

export function groups(jobs: readonly InboxJob[]): { fresh: InboxJob[]; earlier: InboxJob[] } {
  return { fresh: jobs.filter((j) => j.fresh), earlier: jobs.filter((j) => !j.fresh) };
}

// The job to show after `id` leaves the list: the one after it, or the one before when it was last.
export function nextAfter(jobs: readonly InboxJob[], id: string): string | null {
  const i = jobs.findIndex((j) => j.id === id);
  if (i === -1) return jobs[0]?.id ?? null;
  return (jobs[i + 1] ?? jobs[i - 1])?.id ?? null;
}
