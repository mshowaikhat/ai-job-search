// Employers that are not the employer: a recruiting agency posting for a client, or a name that hides who is hiring.
// For a user who follows named banks and telecoms, such a posting answers "who would I work for?" with nothing, so the
// Inbox marks it and lists it below the named employers, unless the user follows that agency (db inboxOrder). Decided
// from the company's name alone, in code.
import { containsPhrase, nameKey } from "./text.ts";

// Names that hide the employer.
const ANONYMOUS = ["confidential", "stealth", "stealth startup", "stealth mode", "undisclosed", "anonymous", "private company", "confidential company", "سري", "شركة سرية"];

// Recruiting agencies and search firms known in the Gulf, by the words of their names.
const KNOWN = [
  "hays", "michael page", "page personnel", "robert walters", "randstad", "adecco", "manpower", "manpowergroup", "kelly services", "morgan mckinley",
  "spencer stuart", "korn ferry", "heidrick struggles", "egon zehnder", "kershaw leonard", "cooper fitch", "talents first", "eram talent",
  "maharah", "jobzella",
];

// Words that make a company a recruiter or a staffing firm. "Human resources" and "talent" alone are not enough ("Talent
// Acquisition" is a team, and "Human Resources Development Fund" is a ministry's fund), so each is paired with what an
// agency calls itself.
const AGENCY_WORDS = [
  "recruitment", "recruiting", "recruiters", "recruiter", "staffing", "headhunter", "headhunters", "headhunting", "executive search",
  "search selection", "talent solutions", "talent partners", "talent hub", "talent acquisition services", "hr solutions", "hr services",
  "hr consultancy", "hr consulting", "human resources solutions", "human resources services", "human resources consultancy",
  "human resources company", "manpower", "placement services", "employment agency", "resourcing", "personnel", "talents",
  "استقطاب", "توظيف", "استقدام", "للموارد البشريه", "للتوظيف", "لخدمات التوظيف",
];
const AGENCY_SUFFIX = /\b(?:human resources|talent|hr)\s*$/i;

export function isAgency(company: string | null | undefined): boolean {
  if (!company) return false;
  const name = company.trim();
  if (!name) return false;
  if (ANONYMOUS.some((w) => nameKey(name) === nameKey(w) || containsPhrase(name, w))) return true;
  if (KNOWN.some((w) => containsPhrase(name, w))) return true;
  if (AGENCY_WORDS.some((w) => containsPhrase(name, w))) return true;
  // "Maharah Human Resources", "Eram Talent": the name ends in what an agency is.
  return AGENCY_SUFFIX.test(name) && nameKey(name).split(" ").length > 1 && !/\b(?:fund|authority|ministry|department|university)\b/i.test(name);
}
