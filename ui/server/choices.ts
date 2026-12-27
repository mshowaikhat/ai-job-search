// The fixed choices preferences.json allows, in a module with no file or process access, so the Settings page can
// list them from the same source the server checks against.
export const RUNTIMES = ["claude", "opencode"] as const;
export type Runtime = (typeof RUNTIMES)[number];
export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "freelance", "internship", "coop"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
// The career stages a user looks for. A title that names another stage is set aside.
export const EXPERIENCE_LEVELS = ["intern", "entry", "mid", "senior"] as const;
export type ExperienceLevel = (typeof EXPERIENCE_LEVELS)[number];
// The most years of experience a posting for each stage asks for; null is no limit.
const LEVEL_YEARS: Record<ExperienceLevel, number | null> = { intern: 0, entry: 2, mid: 5, senior: null };
// The user's own answer for years: a limit, or "none" when they took the one of their stages away.
export type YearsChoice = number | "none";
// The years of experience past which a posting's score is held down (scoring/score.ts yearsCeiling): the user's own
// answer, else the limit of their stages. Null is no limit.
export function yearsLimit({ experience, maxYearsAsked }: { experience: readonly ExperienceLevel[]; maxYearsAsked?: YearsChoice }): number | null {
  return maxYearsAsked === undefined ? levelYears(experience) : maxYearsAsked === "none" ? null : maxYearsAsked;
}
// The limit of the highest stage chosen. Null is no limit: no stage chosen, or senior among them.
export function levelYears(experience: readonly ExperienceLevel[]): number | null {
  const top = EXPERIENCE_LEVELS.findLast((level) => experience.includes(level));
  return top === undefined ? null : LEVEL_YEARS[top];
}
// Whether the person looks for a first job: an internship or an entry-level one.
export const seeksEntry = (experience: readonly ExperienceLevel[]): boolean => experience.includes("intern") || experience.includes("entry");
// Where the work happens. An empty preference allows all three.
export const WORK_MODES = ["onsite", "hybrid", "remote"] as const;
export type WorkMode = (typeof WORK_MODES)[number];
// How often a scheduled refresh runs. "weekdays" is the Saudi working week, Sunday to Thursday; "weekly" runs on
// Thursday and its notification is a digest of the week.
export const CADENCES = ["weekdays", "daily", "every_3_days", "weekly"] as const;
export type Cadence = (typeof CADENCES)[number];
export const BROWSER_WINDOWS = ["headless", "visible"] as const;
export type BrowserWindow = (typeof BROWSER_WINDOWS)[number];
// A removal's reason in the person's own words is one short line: it goes to the AI as data, so it is kept short. The
// Inbox's field stops at it too.
export const MAX_SKIP_NOTE = 120;
// The most jobs one look scores by itself is the person's own number, and there is no limit without one. Setup used to
// write 24 for everyone, so a stored 24 counts as chosen only with `perCheckSet`, which is written with every number the
// person gives.
const SETUP_PER_CHECK = 24;
export const chosenPerCheck = (perCheck: number | undefined, set: boolean | undefined): number | undefined =>
  perCheck === SETUP_PER_CHECK && !set ? undefined : perCheck;
// The most years of experience the AI may read a posting as asking for, and the highest limit a user may set.
export const MAX_YEARS = 60;

// A local day, "YYYY-MM-DD", as schedule.pausedUntil is written.
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const isDay = (v: unknown): v is string => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(v));

// The local day of `now` as "YYYY-MM-DD", the way pausedUntil is written.
export const localDay = (now: Date) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

// Whether scheduled checks are paused on `now`'s local day: paused before pausedUntil, running again on it.
export function pausedOn(schedule: { pausedUntil?: string }, now: Date): boolean {
  return !!schedule.pausedUntil && localDay(now) < schedule.pausedUntil;
}
