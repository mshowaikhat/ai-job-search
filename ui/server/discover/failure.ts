// What a failed read of a company's careers page was, read from the error the app stored, so the page can say it in plain
// words with the next step instead of printing the engine's own English. The engine writes each of these errors itself
// (company.ts, discover.ts), from the prefixes below, so one table writes them and reads them back. Pure, so the page
// can import it.
export const BLOCK_ERROR = {
  robots: "robots.txt disallows ", captcha: "captcha at ", needs_visible: "needs a window you can see at ", refused: "blocked on the ",
} as const;
// The engine's words for a page that passes only in a window the person can see; the Companies screen words it itself,
// from the prefix.
export const needsVisibleError = (url: string) =>
  `${BLOCK_ERROR.needs_visible}${url}; set Browser window to "Open one when needed" in Settings`;
export const NO_LIST_ERROR = "no job list found for ";
// A company whose read outlasted its time in a check (refresh.ts): the check went on without it.
export const SLOW_ERROR = "took too long: ";
export const slowError = (ms: number) => `${SLOW_ERROR}no answer within ${Math.round(ms / 1000)}s, so the check went on without it`;
export const WRONG_SITE_ERROR = "no careers page for ";
// A page whose site's TLS certificate is expired, self-signed or for another name: not a page that is down, and not one
// the app should read past. The ladder writes it (ladder.ts runRung) with what the connection said.
export const CERT_ERROR = "the site's security certificate is not valid: ";
// Node and Bun name the failure in `code` (CERT_HAS_EXPIRED, ERR_TLS_CERT_ALTNAME_INVALID), Chrome in its net error
// (net::ERR_CERT_DATE_INVALID), Windows in its own (SEC_E_CERT_EXPIRED).
const CERT_FAILURE = /CERT_|certificate|SEC_E_UNTRUSTED_ROOT|SSL_ERROR_BAD_CERT/i;
export function certError(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  return CERT_FAILURE.test(`${typeof code === "string" ? code : ""} ${message}`) ? `${CERT_ERROR}${message}` : null;
}

// `no_list`: discovery found no job list. `wrong_site`: the link led to a site that does not look like the company.
// `captcha`, `robots`, `refused`: the page turned the app away. `needs_visible`: the page checks for a real browser in
// the background and passes only in a window a person can see, which the Browser window setting does not allow. `http`: the page answered with an error status.
// `board`: the job system it uses did not give the company's board. `slow`: the read took longer than a check gives one
// company. `other`: anything else, which the page shows as technical detail because no plain sentence is true of it.
export type FailureKind = "no_list" | "wrong_site" | "captcha" | "needs_visible" | "robots" | "refused" | "http" | "board" | "slow" | "other";

export type FailureWhat = { kind: FailureKind; status: number | null };

export function failureWhat(error: string): FailureWhat {
  const text = error.trim();
  for (const [kind, prefix] of [["captcha", BLOCK_ERROR.captcha], ["needs_visible", BLOCK_ERROR.needs_visible], ["robots", BLOCK_ERROR.robots], ["refused", BLOCK_ERROR.refused]] as const) {
    if (text.startsWith(prefix)) return { kind, status: null };
  }
  if (text.startsWith(NO_LIST_ERROR)) return { kind: "no_list", status: null };
  if (text.startsWith(WRONG_SITE_ERROR)) return { kind: "wrong_site", status: null };
  if (text.startsWith(SLOW_ERROR)) return { kind: "slow", status: null };
  const status = /^HTTP (\d{3})$/.exec(text);
  if (status) return { kind: "http", status: Number(status[1]) };
  if (text === "board not found" || text.startsWith("no reader detects ")) return { kind: "board", status: null };
  return { kind: "other", status: null };
}
