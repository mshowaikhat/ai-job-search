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
// region holding one, or, labelled, only a region or only the country around an allowed place. A job that states no
// place (text.ts statesPlace), or names none the app can read (text.ts namesPlace), passes, labelled: `location_not_stated` when its source lists only jobs of the places
// (in place by that fact), `location_unknown` when its source lists jobs anywhere. The second waits for its place: it is
// not scored and not on target until its posting's page or text says where it is (db scoringQueue, evaluateJobs).
// The same verdict decides what a check stores (refresh.ts): a job outside the places is not kept.
//
// Employment type: the source's type, else the title's ("Intern" is an internship, "Co-op" a co-op), else the door the job
// was read from (an internship door's jobs are internships).
//
// A filter the user left empty passes every job with no label. An active
// filter that cannot judge a job (no salary, location or type stated) passes
// it with a label instead of hiding it.
import { WORK_MODES, type EmploymentType } from "./choices.ts";
import type { Job } from "./db/index.ts";
import type { Period, Preferences } from "./prefs.ts";
import type { Verdict } from "./scoring/score.ts";
import { containsPhrase, containsTerm, placeFit, statesPlace, workModeOf } from "./text.ts";

export type FilterJob = Pick<Job, "title" | "location" | "salaryMin" | "salaryMax" | "salaryCurrency"> &
  Partial<Pick<Job, "salaryPeriod" | "employmentType" | "remote" | "description" | "door" | "spansPlaces">>;

export type Label =
  | "salary_not_stated" | "salary_not_comparable" | "location_not_stated" | "location_unknown" | "location_not_specific"
  | "employment_type_not_stated" | "work_mode_not_stated";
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

// Where a job stands against the user's places: in them, in only the region or country around one (`broad`), outside
// them, or `unknown` when it states no place or names none the app can read ("KAFD"). Only a text that names a place
// is ever out: a check deletes what is out (refresh.ts). Every job is in when the user chose none.
export type PlaceVerdict = "in" | "broad" | "out" | "unknown";
export function placeVerdict(job: Pick<FilterJob, "title" | "location" | "remote" | "description">, allowed: readonly string[]): PlaceVerdict {
  if (allowed.length === 0 || workModeOf(job) === "remote") return "in";
  if (!statesPlace(job.location)) return "unknown";
  const fit = placeFit(job.location, allowed);
  return fit === "yes" ? "in" : fit === "broad" ? "broad" : fit === "no" ? "out" : "unknown";
}

// The AI's location verdict (score_verdicts.location) as the app reads it. The person's places decide what is a move, not
// the AI: a FAIL on a job whose stated place is one of them is a PASS, and one that names only the region or country
// around one, which the filter lets through, is a FLAG. With no places chosen the person looks anywhere, so a FAIL is a
// FLAG. It stands on a job that states no place the app can read, and on a remote one that names a country outside the
// places: there the posting's text is all that says where the person must be.
export function locationVerdict(verdict: Verdict, location: string | null, allowed: readonly string[]): Verdict {
  if (verdict !== "FAIL") return verdict;
  if (allowed.length === 0) return "FLAG";
  const fit = statesPlace(location) ? placeFit(location, allowed) : "unknown";
  return fit === "yes" ? "PASS" : fit === "broad" ? "FLAG" : "FAIL";
}

function location(job: FilterJob, { locations: { allowed } }: Preferences): Outcome {
  switch (placeVerdict(job, allowed)) {
    case "in":
      return PASS;
    case "broad":
      return label("location_not_specific");
    case "out":
      return FAIL;
    case "unknown":
      return label(job.spansPlaces ? "location_unknown" : "location_not_stated");
  }
}

const COOP = ["co op", "coop", "تدريب تعاوني", "تعاوني"];
const INTERNSHIP = ["intern", "internship", "summer internship", "trainee", "متدرب", "تدريب"];

// The "Job type: Internship" line the app puts above a LinkedIn posting from the page's criteria list: the stored kinds
// (jobs.employment_type) have no internship.
const INTERNSHIP_LINE = /^[ \t]*job type[ \t]*:[ \t]*internship[ \t]*$/im;

// The source's employment type, else the one the title states, else the one the posting's own line states.
export function employmentTypeOf(job: Pick<FilterJob, "title" | "employmentType" | "description" | "door">): EmploymentType | null {
  if (job.employmentType) return job.employmentType;
  if (COOP.some((w) => containsPhrase(job.title, w))) return "coop";
  // A job from a company's internship door (discover/doors.ts) is an internship, whatever its title says.
  if (job.door === "internship") return "internship";
  if (INTERNSHIP.some((w) => containsPhrase(job.title, w)) || (job.description && INTERNSHIP_LINE.test(job.description))) return "internship";
  return null;
}

function employmentType(job: FilterJob, { employmentTypes }: Preferences): Outcome {
  if (employmentTypes.length === 0) return PASS;
  const type = employmentTypeOf(job);
  if (!type) return label("employment_type_not_stated");
  return employmentTypes.includes(type) ? PASS : FAIL;
}

function titleTerms(job: FilterJob, { excludeTitleTerms }: Preferences): Outcome {
  return excludeTitleTerms.some((term) => containsTerm(job.title, term)) ? FAIL : PASS;
}

const FILTERS = [
  { name: "salary", test: salary },
  { name: "work_mode", test: workMode },
  { name: "location", test: location },
  { name: "employment_type", test: employmentType },
  { name: "title_terms", test: titleTerms },
] as const satisfies readonly { name: string; test: (job: FilterJob, prefs: Preferences) => Outcome }[];

export type FilterName = (typeof FILTERS)[number]["name"];

export function applyFilters(job: FilterJob, prefs: Preferences): { passed: boolean; failed: FilterName[]; labels: Label[] } {
  const failed: FilterName[] = [];
  const labels: Label[] = [];
  for (const { name, test } of FILTERS) {
    const outcome = test(job, prefs);
    if (!outcome.pass) failed.push(name);
    else if (outcome.label) labels.push(outcome.label);
  }
  return { passed: failed.length === 0, failed, labels };
}
