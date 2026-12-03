// What a failed read of a company's careers page was, read from the error the app stored, so the page can say it in plain
// words with the next step instead of printing the engine's own English. The engine writes each of these errors itself
// (company.ts, discover.ts), from the prefixes below, so one table writes them and reads them back. Pure, so the page
// can import it.
export const BLOCK_ERROR = { robots: "robots.txt disallows ", captcha: "captcha at ", refused: "blocked on the " } as const;
export const NO_LIST_ERROR = "no job list found for ";
export const WRONG_SITE_ERROR = "no careers page for ";

// `no_list`: discovery found no job list. `wrong_site`: the link led to a site that does not look like the company.
// `captcha`, `robots`, `refused`: the page turned the app away. `http`: the page answered with an error status.
// `board`: the job system it uses did not give the company's board. `other`: anything else, which the page shows as
// technical detail because no plain sentence is true of it.
export type FailureKind = "no_list" | "wrong_site" | "captcha" | "robots" | "refused" | "http" | "board" | "other";

export type FailureWhat = { kind: FailureKind; status: number | null };

export function failureWhat(error: string): FailureWhat {
  const text = error.trim();
  for (const [kind, prefix] of [["captcha", BLOCK_ERROR.captcha], ["robots", BLOCK_ERROR.robots], ["refused", BLOCK_ERROR.refused]] as const) {
    if (text.startsWith(prefix)) return { kind, status: null };
  }
  if (text.startsWith(NO_LIST_ERROR)) return { kind: "no_list", status: null };
  if (text.startsWith(WRONG_SITE_ERROR)) return { kind: "wrong_site", status: null };
  const status = /^HTTP (\d{3})$/.exec(text);
  if (status) return { kind: "http", status: Number(status[1]) };
  if (text === "board not found" || text.startsWith("no reader detects ")) return { kind: "board", status: null };
  return { kind: "other", status: null };
}
