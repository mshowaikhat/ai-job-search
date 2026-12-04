// The hand-off for a careers page behind a captcha. Discovery never passes one. A person does, in the app's own visible
// browser window (the profile the ladder's visible rung uses, so the page remembers the pass), and discovery is then
// run again from that rung. The window stays open while the person works, so it is closed before the retry: a profile
// opens in one browser at a time. A page that only checks for a real browser in the background is not handed over here:
// it needs nothing from a person, and is read in the same window with no hand-off (setup_companies.ts --visible-url).
import type { Runner } from "../fetch/ladder.ts";

export const CAPTCHA_SESSION = "captcha-open";
const TIMEOUT_MS = 60_000;
// Long enough to pass a check, short enough that a window nobody came back to ends itself.
const WINDOW_IDLE = "15m";

export type Opened = { ok: true } | { ok: false; message: string };

export async function openForPerson(url: string, profileDir: string, runner: Runner): Promise<Opened> {
  const proc = await runner.exec(
    ["agent-browser", "--session", CAPTCHA_SESSION, "--json", "--idle-timeout", WINDOW_IDLE, "--headed", "--profile", profileDir, "open", url],
    TIMEOUT_MS,
  );
  let out: { success?: boolean; error?: string | null } = {};
  try {
    out = JSON.parse(proc.stdout);
  } catch {
    // Not JSON: the message below says what the tool printed.
  }
  return out.success ? { ok: true } : { ok: false, message: out.error ?? (proc.stderr || proc.stdout || `exit ${proc.code}`).trim().slice(0, 200) };
}

// Closes the window openForPerson left, if there is one. A window the person already closed is not an error.
export async function closeForPerson(runner: Runner): Promise<void> {
  await runner.exec(["agent-browser", "--session", CAPTCHA_SESSION, "close"], TIMEOUT_MS);
}
