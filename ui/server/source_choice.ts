// Which sources read a followed company: the rule, in one place. A check uses it to decide whether to read LinkedIn for
// a company, and the Companies row uses it to say in words which sources are read. Nothing else decides.
//
//   LinkedIn off in Settings (or "also search for each company I follow" off): the careers page only.
//   LinkedIn on with that search on: every followed company is read on its careers page AND on LinkedIn, on every check.
//   Many Saudi companies post on LinkedIn first and update their own site late, so one source never stands in for the
//   other: a LinkedIn block or failure never hides what the careers page listed, and the reverse.
//   A company with no careers page is read on LinkedIn only; with LinkedIn off it is not read at all, and the row says so.
//   A company the person turned LinkedIn off for (`linkedin: false` in its entry, "Don't read on LinkedIn" in its row
//   menu) is read on its careers page only, whatever Settings say. The choice has no meaning without a careers page.
//
// The same job found on both sources is shown once, with the careers page's link as the main one (dedup.ts).

// What is known of a company's careers page. `unread`: found, not read yet. `listed`: the last read listed jobs.
// `empty`: it loaded and listed none. `no_list`: no list of jobs was found at the link. `failed`: it turned the app
// away or did not answer. It does not choose the sources any more; the row words its problem from it.
export const CAREERS_STATES = ["unread", "listed", "empty", "no_list", "failed"] as const;
export type CareersState = (typeof CAREERS_STATES)[number];

export type SourceChoice = {
  // What the careers page is like now.
  why: CareersState;
  // True when the company's careers page is read: it has one.
  careers: boolean;
  // True when the company's jobs on LinkedIn are read, beside its careers page or, with no page, alone.
  linkedin: boolean;
  // True when LinkedIn is on and the person turned it off for this company: the row offers to read it there again.
  optedOut: boolean;
};

export type LinkedInUse = { enabled: boolean; followedCompanies: boolean };

// LinkedIn is available for a followed company only when the person turned it on, and did not turn off the search of
// followed companies.
export const linkedinFor = (settings: LinkedInUse): boolean => settings.enabled && settings.followedCompanies;

export type SourceFacts = {
  // The company has a careers page.
  page: boolean;
  careers: CareersState;
  // LinkedIn is on for followed companies (linkedinFor).
  linkedinOn: boolean;
  // The company's own opt-out of LinkedIn.
  linkedinOff: boolean;
};

export function chooseSource({ page, careers, linkedinOn, linkedinOff }: SourceFacts): SourceChoice {
  const optedOut = page && linkedinOn && linkedinOff;
  return { why: careers, careers: page, linkedin: linkedinOn && !optedOut, optedOut };
}
