// The questions /setup answers, in the order it settles them, the preference fields each answers, and how each is
// settled: "asked" is put to the user, "first message" is read from the user's first message and confirmed in the
// welcome, "default" is not asked but shown in one summary of defaults the user may change. setup.md has one
// "### <n>. <title> (`<id>`)" heading per question, setup_apply.ts reads answers keyed by these ids, and a test fails
// when the app's preference parser reads a field that no question here answers.
export const QUESTIONS = [
  { id: "language", how: "first message", fields: [] },
  { id: "beginner", how: "asked", fields: ["beginner"] },
  { id: "profile", how: "asked", fields: [] },
  { id: "cvLocation", how: "asked", fields: [] },
  { id: "careerGoals", how: "asked", fields: [] },
  { id: "roles", how: "asked", fields: ["roles"] },
  { id: "experience", how: "asked", fields: ["experience"] },
  { id: "student", how: "asked", fields: ["student"] },
  { id: "graduatePrograms", how: "asked", fields: ["graduatePrograms"] },
  { id: "tamheer", how: "asked", fields: ["tamheer"] },
  { id: "places", how: "asked", fields: ["locations.allowed"] },
  { id: "workModes", how: "asked", fields: ["workModes"] },
  { id: "employmentTypes", how: "asked", fields: ["employmentTypes"] },
  { id: "pay", how: "asked", fields: ["salaryMin.amount", "salaryMin.currency", "salaryMin.period"] },
  { id: "leaveOut", how: "asked", fields: ["excludeTitleTerms"] },
  { id: "linkedin", how: "asked", fields: ["linkedin.enabled", "linkedin.followedCompanies", "linkedin.locations"] },
  { id: "companies", how: "asked", fields: [] },
  { id: "scoring", how: "asked", fields: ["scoring.runtime", "scoring.model", "scoring.effort"] },
  { id: "scheduledScoring", how: "default", fields: ["scoring.auto", "scoring.perCheck", "scoring.perCheckSet"] },
  { id: "schedule", how: "default", fields: ["schedule.enabled", "schedule.cadence", "schedule.time", "schedule.notify"] },
  { id: "browser", how: "default", fields: ["browser.maxRung"] },
  { id: "browseExtension", how: "default", fields: ["browser.browseExtension"] },
  { id: "shortcut", how: "default", fields: [] },
] as const satisfies readonly { id: string; how: "asked" | "first message" | "default"; fields: readonly string[] }[];

export type QuestionId = (typeof QUESTIONS)[number]["id"];
export const QUESTION_IDS: readonly QuestionId[] = QUESTIONS.map((q) => q.id);

// Fields the parser reads that setup deliberately never writes, each with the reason.
export const NOT_ASKED: Readonly<Record<string, string>> = {
  "linkedin.keywords": "the older name for roles, read from files written before roles existed",
  "locations.remote": "the older remote switch, which workModes replaces",
  "schedule.pausedUntil": "a pause the user sets from the app",
  maxYearsAsked: "the limit of the levels chosen until the user sets one or takes it away on the Preferences screen, where the jobs it would set aside show at once",
  "browser.readDespiteRobots": "off until the user turns on Settings' Pages closed to apps switch; question 21 only says it exists, and no answer is saved",
  "telegram.channels": "no channels until the user names one; an agent adds it with bun run app telegram add <channel>",
};
