// The fixed choices preferences.json allows, in a module with no file or process access, so the Settings page can
// list them from the same source the server checks against.
export const RUNTIMES = ["claude", "opencode"] as const;
export type Runtime = (typeof RUNTIMES)[number];
export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "freelance"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
// How often a scheduled refresh runs. "weekdays" is the Saudi working week, Sunday to Thursday; "weekly" runs on
// Thursday and its notification is a digest of the week.
export const CADENCES = ["weekdays", "daily", "every_3_days", "weekly"] as const;
export type Cadence = (typeof CADENCES)[number];
export const BROWSER_WINDOWS = ["headless", "visible"] as const;
export type BrowserWindow = (typeof BROWSER_WINDOWS)[number];
