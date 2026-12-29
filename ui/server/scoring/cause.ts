// What a plain AI failure (problem "failed") was, read from the AI program's own message, so the page can say it in
// plain words: the program is signed out, the chosen model is not there, the service could not be reached or is busy,
// or it refused the request. Anything else is "unknown", shown with the program's last line. Pure, so the page can
// import it.
export const CAUSES = ["signed_out", "no_model", "offline", "busy", "refused", "unknown"] as const;
export type Cause = (typeof CAUSES)[number];

const RULES: [Cause, RegExp][] = [
  ["signed_out", /not logged in|log ?in again|\/login\b|invalid (?:api|x-api) key|authenticat|unauthori[sz]ed|\b401\b|\b403\b|oauth token|expired token|invalid_grant|refresh token|oauth refresh|credentials/i],
  ["no_model", /\bmodel\b.*\b(?:not found|does not exist|doesn't exist|unknown|invalid|not available|not supported)|no such model|model_not_found|ProviderModelNotFound|\b404\b/i],
  ["offline", /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|fetch failed|network|unable to connect|socket hang up/i],
  ["busy", /overloaded|\b529\b|\b50[0234]\b|internal server error|service unavailable|bad gateway|server error/i],
  ["refused", /\b400\b|\b413\b|too long|too large|context (?:length|window)|invalid_request/i],
];

export const causeOf = (error: string): Cause => RULES.find(([, re]) => re.test(error))?.[0] ?? "unknown";

// The AI program's last line: the last line of its message with words in it, cut short.
export const lastLine = (error: string): string =>
  error.trim().split(/\r?\n/).map((l) => l.trim()).filter((l) => /\p{L}/u.test(l)).at(-1)?.slice(0, 300) ?? error.trim().slice(0, 300);
