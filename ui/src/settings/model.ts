// The Settings screen's rules, free of React so tests can hold them.
import { localDay, PER_CHECK, type Cadence } from "../../server/choices.ts";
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

// How long "Pause" offers at one press; any other length is a day picked in the calendar.
export const PAUSES = ["week", "twoWeeks", "month"] as const;
export type Pause = (typeof PAUSES)[number];

// The day scheduled checks run again after a pause of `pause` that starts on `now`'s day. A month from the 31st ends
// on the last day of the next month, not in the one after.
export function pauseEnd(pause: Pause, now: Date): string {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (pause !== "month") day.setDate(day.getDate() + (pause === "week" ? 7 : 14));
  else {
    day.setMonth(day.getMonth() + 1);
    if (day.getDate() !== now.getDate()) day.setDate(0);
  }
  return localDay(day);
}

// The first day a pause can end on: tomorrow, since a pause until today pauses nothing.
export const firstPauseEnd = (now: Date) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));

// The most jobs one look scores.
export const perCheckOf = (scoring: SettingsView["scoring"]): number => scoring?.perCheck ?? PER_CHECK;

// The times of day "At" offers: every half hour, and the stored time when a hand-edited file holds another.
export function timeChoices(stored: string): string[] {
  const grid = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
  return grid.includes(stored) ? grid : [...grid, stored].sort();
}
