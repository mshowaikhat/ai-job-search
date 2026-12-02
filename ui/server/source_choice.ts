// Which source reads a followed company: the rule, in one place. A check uses it to decide whether to search LinkedIn
// for a company, and the Companies row uses it to say in words which source is being read and why. Nothing else decides.
//
//   The company's own careers page is the first source, and it is read on every check, because a page that failed
//   once may answer the next time.
//   When that page cannot be listed, did not answer, or lists nothing, and LinkedIn is on in Settings with "also
//   search for each company I follow", the company's jobs on LinkedIn, in the person's places, are added.
//   A page that lists jobs, or has not been read yet, never brings LinkedIn in: the two are not read together without
//   saying so.

// What is known of a company's careers page. `unread`: found, not read yet. `listed`: the last read listed jobs.
// `empty`: it loaded and listed none. `no_list`: no list of jobs was found at the link. `failed`: it turned the app
// away or did not answer.
export const CAREERS_STATES = ["unread", "listed", "empty", "no_list", "failed"] as const;
export type CareersState = (typeof CAREERS_STATES)[number];

export type SourceChoice = {
  // Why this choice: what the careers page is like now.
  why: CareersState;
  // True when the company's LinkedIn jobs are read as well as its careers page.
  linkedin: boolean;
};

export type LinkedInUse = { enabled: boolean; followedCompanies: boolean };

// LinkedIn is available for a followed company only when the person turned it on, and did not turn off the search of
// followed companies.
export const linkedinFor = (settings: LinkedInUse): boolean => settings.enabled && settings.followedCompanies;

// The states of a careers page that bring LinkedIn in.
export type FallbackWhy = Extract<CareersState, "empty" | "no_list" | "failed">;

// Whether a careers page in this state needs LinkedIn beside it.
export const needsFallback = (state: CareersState): state is FallbackWhy => state === "empty" || state === "no_list" || state === "failed";

export function chooseSource(careers: CareersState, linkedinOn: boolean): SourceChoice {
  return { why: careers, linkedin: linkedinOn && needsFallback(careers) };
}
