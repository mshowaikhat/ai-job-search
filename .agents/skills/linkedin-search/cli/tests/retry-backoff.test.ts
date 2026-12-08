import { afterEach, describe, expect, test } from "bun:test";
import { htmlFetch } from "../src/helpers";

// The portal contract requires backoff on 429/5xx. These tests pin the retry
// loop offline: a stubbed fetch counts attempts, and a stubbed setTimeout
// fires immediately so the exhaustion case does not sleep through the real
// 500ms -> 8s backoff schedule.

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
});

function instantTimers() {
  globalThis.setTimeout = ((fn: () => void) =>
    originalSetTimeout(fn, 0)) as unknown as typeof setTimeout;
}

function stubFetch(responses: Array<() => Response>): { calls: number } {
  const state = { calls: 0 };
  globalThis.fetch = (async () => {
    const i = Math.min(state.calls, responses.length - 1);
    state.calls++;
    return responses[i]();
  }) as unknown as typeof fetch;
  return state;
}

describe("htmlFetch retry/backoff", () => {
  test("retries a 429 and succeeds on the next attempt", async () => {
    instantTimers();
    const state = stubFetch([
      () => new Response("", { status: 429 }),
      () => new Response("<html>ok</html>", { status: 200 }),
    ]);

    const html = await htmlFetch("https://www.linkedin.com/x");
    expect(html).toContain("ok");
    expect(state.calls).toBe(2);
  });

  test("returns the documented empty string on 404 without retrying", async () => {
    const state = stubFetch([() => new Response("", { status: 404 })]);

    const html = await htmlFetch("https://www.linkedin.com/x");
    expect(html).toBe("");
    expect(state.calls).toBe(1);
  });

  test("with no retries (--no-retry) a 429 fails on the first attempt", async () => {
    const state = stubFetch([
      () => new Response("", { status: 429 }),
      () => new Response("<html>ok</html>", { status: 200 }),
    ]);

    await expect(htmlFetch("https://www.linkedin.com/x", 0)).rejects.toThrow(/429/);
    expect(state.calls).toBe(1);
  });

  test("told to (--print-sent), it prints the moment each request is sent, before it is answered", async () => {
    const originalWrite = process.stderr.write;
    const printed: string[] = [];
    let before = 0;
    globalThis.fetch = (async () => {
      before = printed.length;
      return new Response("<html>ok</html>", { status: 200 });
    }) as unknown as typeof fetch;
    process.stderr.write = ((chunk: string) => (printed.push(chunk), true)) as typeof process.stderr.write;
    const from = Date.now();
    try {
      await htmlFetch("https://www.linkedin.com/x", 0, true);
    } finally {
      process.stderr.write = originalWrite;
    }
    expect(before).toBe(1);
    const { sent } = JSON.parse(printed[0]!) as { sent: number };
    expect(sent).toBeGreaterThanOrEqual(from);
    expect(sent).toBeLessThanOrEqual(Date.now());
  });

  test("gives up after the initial attempt plus six retries on persistent 5xx", async () => {
    instantTimers();
    const state = stubFetch([() => new Response("", { status: 500 })]);

    await expect(htmlFetch("https://www.linkedin.com/x")).rejects.toThrow(/500/);
    expect(state.calls).toBe(7);
  });
});
