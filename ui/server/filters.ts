// Hard filters. A job that fails any of them is hidden; nothing here scores.
//
// Salary: compared only when the posting states an amount, a currency equal to
// the minimum's, and a period. Month and year convert at 12 months a year.
// Another currency is never converted (no FX guess) and a missing period is
// never assumed; both pass with `salary_not_comparable`. A range passes when
// its top reaches the minimum, since the job could pay it.
//
// Work mode: a job whose stated mode (workModeOf) the user does not allow fails. A job that states none passes,
// labelled when the user allows only some modes.
//
// Location: a remote job ignores places. Any other job must name an allowed place (text.ts placeFit): a city, a
// region holding one, or, labelled, only a region or only the country around an allowed place.
//
// Employment type: the source's type, else the title's ("Intern" is an internship, "Co-op" a co-op).
//
// A filter the user left empty passes every job with no label. An active
// filter that cannot judge a job (no salary, location or type stated) passes
// it with a label instead of hiding it.
import { WORK_MODES, type EmploymentType } from "./choices.ts";
import type { Job } from "./db/index.ts";
import type { Period, Preferences } from "./prefs.ts";
import { containsPhrase, placeFit, workModeOf } from "./text.ts";

export type FilterJob = Pick<Job, "title" | "location" | "salaryMin" | "salaryMax" | "salaryCurrency"> &
  Partial<Pick<Job, "salaryPeriod" | "employmentType" | "remote" | "description" | "postedAt">>;

export type Label =
  | "salary_not_stated" | "salary_not_comparable" | "location_not_stated" | "location_not_specific" | "employment_type_not_stated"
  | "work_mode_not_stated";
type Outcome = { pass: true; label?: Label } | { pass: false };

const PASS: Outcome = { pass: true };
const FAIL: Outcome = { pass: false };
const label = (l: Label): Outcome => ({ pass: true, label: l });
const monthly = (amount: number, period: Period) => (period === "year" ? amount / 12 : amount);

function salary(job: FilterJob, { salaryMin: min }: Preferences): Outcome {
  if (!min) return PASS;
  const top = job.salaryMax ?? job.salaryMin;
  if (top == null) return label("salary_not_stated");
  if (job.salaryCurrency?.toUpperCase() !== min.currency || !job.salaryPeriod) return label("salary_not_comparable");
  return monthly(top, job.salaryPeriod) >= monthly(min.amount, min.period) ? PASS : FAIL;
}

const allModes = (modes: readonly string[]) => modes.length === 0 || WORK_MODES.every((m) => modes.includes(m));

function workMode(job: FilterJob, { workModes }: Preferences): Outcome {
  if (allModes(workModes)) return PASS;
  const mode = workModeOf(job);
  if (!mode) return label("work_mode_not_stated");
  return workModes.includes(mode) ? PASS : FAIL;
}

function location(job: FilterJob, { locations: { allowed } }: Preferences): Outcome {
  if (allowed.length === 0 || workModeOf(job) === "remote") return PASS;
  if (!job.location) return label("location_not_stated");
  const fit = placeFit(job.location, allowed);
  return fit === "yes" ? PASS : fit === "broad" ? label("location_not_specific") : FAIL;
}

const COOP = ["co op", "coop", "تدريب تعاوني", "تعاوني"];
const INTERNSHIP = ["intern", "internship", "summer internship", "trainee", "متدرب", "تدريب"];

// The "Job type: Internship" line the app puts above a LinkedIn posting from the page's criteria list: the stored kinds
// (jobs.employment_type) have no internship.
const INTERNSHIP_LINE = /^[ \t]*job type[ \t]*:[ \t]*internship[ \t]*$/im;

// The source's employment type, else the one the title states, else the one the posting's own line states.
export function employmentTypeOf(job: Pick<FilterJob, "title" | "employmentType" | "description">): EmploymentType | null {
  if (job.employmentType) return job.employmentType;
  if (COOP.some((w) => containsPhrase(job.title, w))) return "coop";
  if (INTERNSHIP.some((w) => containsPhrase(job.title, w)) || (job.description && INTERNSHIP_LINE.test(job.description))) return "internship";
  return null;
}

function employmentType(job: FilterJob, { employmentTypes }: Preferences): Outcome {
  if (employmentTypes.length === 0) return PASS;
  const type = employmentTypeOf(job);
  if (!type) return label("employment_type_not_stated");
  return employmentTypes.includes(type) ? PASS : FAIL;
}

// How old a posting may be, by the day it states it was posted: the scraper's 14-day window, which a long-open board
// posting or a LinkedIn card from a wide look-back does not keep on its own. A posting that states no day passes: the
// Inbox says when it was found instead.
export const FRESH_DAYS = 14;

function age(job: FilterJob, _prefs: Preferences, today: Date): Outcome {
  const day = job.postedAt;
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return PASS;
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(y, m - 1, d).getTime()) / 86_400_000);
  return days > FRESH_DAYS ? FAIL : PASS;
}

function titleTerms(job: FilterJob, { excludeTitleTerms }: Preferences): Outcome {
  return excludeTitleTerms.some((term) => containsPhrase(job.title, term)) ? FAIL : PASS;
}

const FILTERS = [
  { name: "salary", test: salary },
  { name: "work_mode", test: workMode },
  { name: "location", test: location },
  { name: "employment_type", test: employmentType },
  { name: "title_terms", test: titleTerms },
  { name: "age", test: age },
] as const satisfies readonly { name: string; test: (job: FilterJob, prefs: Preferences, today: Date) => Outcome }[];

export type FilterName = (typeof FILTERS)[number]["name"];

export function applyFilters(job: FilterJob, prefs: Preferences, today = new Date()): { passed: boolean; failed: FilterName[]; labels: Label[] } {
  const failed: FilterName[] = [];
  const labels: Label[] = [];
  for (const { name, test } of FILTERS) {
    const outcome = test(job, prefs, today);
    if (!outcome.pass) failed.push(name);
    else if (outcome.label) labels.push(outcome.label);
  }
  return { passed: failed.length === 0, failed, labels };
}
