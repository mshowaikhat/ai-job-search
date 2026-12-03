// An offline web for the ladder: each URL answers with scripted pages for the
// plain rung and for the browser, and robots.txt answers per URL.
import { jobAnchors, type Page } from "../server/fetch/detect.ts";
import type { Outcome, Proc, Runner } from "../server/fetch/ladder.ts";
import type { ListRead } from "../server/fetch/list.ts";

// A list read as the ladder answers it, for a test that scripts the answer: the page's own job links, read at the rung
// the outcome names.
export function listRead(outcome: Outcome): ListRead {
  const rung = "rung" in outcome ? outcome.rung : "plain";
  const found = outcome.kind === "ok" ? rung : null;
  return {
    outcome,
    anchors: outcome.kind === "ok" ? jobAnchors(outcome.html, outcome.finalUrl) : [],
    found,
    how: { start: rung, remembered: false, steps: [{ rung, code: found ? "found" : "failed" }] },
  };
}

export type FakePage = { plain?: string; browser?: string; status?: number; disallowed?: boolean };

const FILLER = `<p>${"We build the future of the Kingdom with people who care. ".repeat(6)}</p>`;
export const html = (body: string) => `<html><body>${FILLER}${body}</body></html>`;
export const SHELL = `<html><body><div id="root"></div><script src="/app.js"></script></body></html>`;
export const CAPTCHA = `<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>`;

export function fakeWeb(site: Record<string, FakePage>) {
  const fetched: string[] = [];
  const opened: string[] = [];
  const sessions = new Set<string>();
  const ok = (data: object): Proc => ({ code: 0, stdout: JSON.stringify({ success: true, data, error: null }), stderr: "" });
  let current = "";
  const runner: Runner = {
    async exec(cmd) {
      if (cmd[0] === "python" || cmd[0] === "python3") {
        const url = cmd.at(-1)!;
        return site[url]?.disallowed ? { code: 1, stdout: "DISALLOWED for * - do not retry", stderr: "" } : { code: 0, stdout: "ALLOWED", stderr: "" };
      }
      sessions.add(cmd[cmd.indexOf("--session") + 1]!);
      if (cmd.includes("open")) {
        current = cmd.at(-1)!;
        opened.push(current);
      }
      if (cmd.includes("eval")) {
        const body = site[current]?.browser ?? site[current]?.plain;
        if (body === undefined) return { code: 1, stdout: JSON.stringify({ success: false, error: "net::ERR_NAME_NOT_RESOLVED" }), stderr: "" };
        return ok({ result: JSON.stringify({ url: current, status: 200, html: body }) });
      }
      return ok({});
    },
    async http(url): Promise<Page> {
      fetched.push(url);
      const page = site[url];
      if (!page) return { status: 404, finalUrl: url, html: "<html>Not found</html>" };
      return { status: page.status ?? 200, finalUrl: url, html: page.plain ?? SHELL };
    },
    daemonPid: () => null,
  };
  return { runner, fetched, opened, sessions };
}
