// The questions /setup asks, in the order it asks them, and the preference fields each answers. setup.md has one
// "### <n>. <title> (`<id>`)" heading per question, setup_apply.ts reads answers keyed by these ids, and a test fails
// when the app's preference parser reads a field that no question here answers.
export const QUESTIONS = [
  { id: "language", fields: [] },
  { id: "beginner", fields: ["beginner"] },
  { id: "profile", fields: [] },
  { id: "roles", fields: ["roles"] },
  { id: "experience", fields: ["experience"] },
  { id: "places", fields: ["locations.allowed"] },
  { id: "workModes", fields: ["workModes"] },
  { id: "employmentTypes", fields: ["employmentTypes"] },
  { id: "pay", fields: ["salaryMin.amount", "salaryMin.currency", "salaryMin.period"] },
  { id: "leaveOut", fields: ["excludeTitleTerms"] },
  { id: "linkedin", fields: ["linkedin.enabled", "linkedin.followedCompanies", "linkedin.locations"] },
  { id: "companies", fields: [] },
  { id: "scoring", fields: ["scoring.runtime", "scoring.model", "scoring.effort"] },
  // Written only when the app's parser takes them; until then setup keeps the answer in profile/setup.json.
  { id: "scheduledScoring", fields: [], laterFields: ["scoring.auto", "scoring.perCheck"] },
  { id: "schedule", fields: ["schedule.cadence", "schedule.time", "schedule.notify"] },
  { id: "browser", fields: ["browser.maxRung"] },
  { id: "browseExtension", fields: ["browser.browseExtension"] },
  { id: "shortcut", fields: [] },
] as const satisfies readonly { id: string; fields: readonly string[]; laterFields?: readonly string[] }[];

export type QuestionId = (typeof QUESTIONS)[number]["id"];
export const QUESTION_IDS: readonly QuestionId[] = QUESTIONS.map((q) => q.id);

// Fields the parser reads that setup deliberately never writes, each with the reason.
export const NOT_ASKED: Readonly<Record<string, string>> = {
  "linkedin.keywords": "the older name for roles, read from files written before roles existed",
  "locations.remote": "the older remote switch, which workModes replaces",
  "schedule.pausedUntil": "a pause the user sets from the app",
};
