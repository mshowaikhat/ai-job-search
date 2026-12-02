// The Settings screen's rules, free of React so tests can hold them.
import { PER_CHECK, type Cadence } from "../../server/choices.ts";
import type { SettingsView } from "../lib/api.ts";

type Schedule = SettingsView["schedule"];
export type ScheduleChoice = Cadence | "off";

// What "How often" shows. The file says whether automatic looks are on; a file written before the app could set that
// leaves it to what this computer's own schedule says (`installed`), and nothing is chosen until that is known.
export function scheduleChoice(schedule: Schedule, installed: boolean | null): ScheduleChoice | null {
  const on = schedule.enabled ?? installed;
  return on === null ? null : on ? schedule.cadence : "off";
}

// The schedule after "How often" is set: off keeps the rhythm, the time and the notice for when it is turned on again.
export function withSchedule(schedule: Schedule, choice: ScheduleChoice): Schedule {
  return choice === "off" ? { ...schedule, enabled: false } : { ...schedule, cadence: choice, enabled: true };
}

// The most jobs one look scores.
export const perCheckOf = (scoring: SettingsView["scoring"]): number => scoring?.perCheck ?? PER_CHECK;

// The times of day "At" offers: every half hour, and the stored time when a hand-edited file holds another.
export function timeChoices(stored: string): string[] {
  const grid = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
  return grid.includes(stored) ? grid : [...grid, stored].sort();
}
