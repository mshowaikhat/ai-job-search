// Hard filters. A job that fails any of them is hidden; nothing here scores.
//
// Salary: compared only when the posting states an amount, a currency equal to
// the minimum's, and a period. Month and year convert at 12 months a year.
// Another currency is never converted (no FX guess) and a missing period is
// never assumed; both pass with `salary_not_comparable`. A range passes when
// its top reaches the minimum, since the job could pay it.
//
// Location: a remote job passes when remote is allowed; otherwise the job must
// name an allowed place ("Riyadh or remote" still passes a Riyadh-only user).
//
// A filter the user left empty passes every job with no label. An active
// filter that cannot judge a job (no salary, location or type stated) passes
// it with a label instead of hiding it.
import type { Job } from "./db/index.ts";
import type { EmploymentType, Period, Preferences } from "./prefs.ts";
import { containsPhrase, places } from "./text.ts";

export interface FilterJob extends Pick<Job, "title" | "location" | "salaryMin" | "salaryMax" | "salaryCurrency"> {
  salaryPeriod?: Period | null;
  employmentType?: EmploymentType | null;
}

export type Label = "salary_not_stated" | "salary_not_comparable" | "location_not_stated" | "employment_type_not_stated";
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

function location(job: FilterJob, { locations: { allowed, remote } }: Preferences): Outcome {
  if (allowed.length === 0 && remote) return PASS;
  if (!job.location) return label("location_not_stated");
  const here = places(job.location);
  if (here.has("remote") && remote) return PASS;
  if (allowed.length === 0) return here.has("remote") ? FAIL : PASS;
  const text = job.location;
  return allowed.some((want) => containsPhrase(text, want) || [...places(want)].some((p) => here.has(p))) ? PASS : FAIL;
}

function employmentType(job: FilterJob, { employmentTypes }: Preferences): Outcome {
  if (employmentTypes.length === 0) return PASS;
  if (!job.employmentType) return label("employment_type_not_stated");
  return employmentTypes.includes(job.employmentType) ? PASS : FAIL;
}

function titleTerms(job: FilterJob, { excludeTitleTerms }: Preferences): Outcome {
  return excludeTitleTerms.some((term) => containsPhrase(job.title, term)) ? FAIL : PASS;
}

const FILTERS = [
  { name: "salary", test: salary },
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
