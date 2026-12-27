// The Inbox's search and its last-look filter, shared by the page (the jobs it holds) and the server (the set-aside jobs it pages).

// Letters as a search compares them: case, Arabic marks and the forms of alef, yeh and teh marbuta make no difference.
export const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ًͯ-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .trim();

// Whether the last look for new jobs found this job (first seen while it read, `since` to `until`), or found it again
// and folded that copy into it (`into`).
export type LookFound = { since: string; until: string; into: readonly string[] };
export const foundInLook = (job: { id: string; firstSeen: string }, look: LookFound | null): boolean =>
  look !== null && (newInLook(job, look) || look.into.includes(job.id));
export const newInLook = ({ firstSeen }: { firstSeen: string }, { since, until }: Omit<LookFound, "into">): boolean => firstSeen >= since && firstSeen <= until;

// A job matches a search when every word of it is in the title or the company.
export function matches(job: { title: string; company: string | null }, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(`${job.title} ${job.company ?? ""}`);
  return words.every((w) => hay.includes(w));
}
