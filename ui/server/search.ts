// The Inbox's search, shared by the page (the jobs it holds) and the server (the set-aside jobs it pages).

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

// A job matches a search when every word of it is in the title or the company.
export function matches(job: { title: string; company: string | null }, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(`${job.title} ${job.company ?? ""}`);
  return words.every((w) => hay.includes(w));
}
