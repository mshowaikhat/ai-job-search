// The page connection shots.ts evaluates scripts over answers as `agent-browser eval` does, and emulates media.
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { mediaEmulator } from "../scripts/cdp_media.ts";
import { browserSession } from "../scripts/shots.ts";

const FIXTURE = pathToFileURL(join(import.meta.dir, "fixtures", "shots-bad.html")).href;
const hasBrowser = Bun.which("agent-browser") !== null;
const ab = browserSession(`cdp-media-test-${process.pid}`);

afterAll(async () => {
  if (hasBrowser) await ab("close").catch(() => {});
});

test.skipIf(!hasBrowser)(
  "scripts and media go over one page connection",
  async () => {
    await ab("open", FIXTURE);
    const page = await mediaEmulator(String((await ab("get", "cdp-url")).cdpUrl), FIXTURE);
    try {
      // A value, a settled promise and a script's last statement, as `agent-browser eval` gives them.
      expect(await page.evaluate("JSON.stringify({ two: 1 + 1 })")).toBe('{"two":2}');
      expect(await page.evaluate("new Promise((r) => setTimeout(() => r('later'), 20))")).toBe("later");
      expect(await page.evaluate("const n = 1; n + 1")).toBe(2);
      await expect(page.evaluate("null.x")).rejects.toThrow("Evaluation error");
      // The same page the CLI drives: a mark set over one is read over the other.
      await page.evaluate("window.__mark = 'set'");
      expect((await ab("eval", "window.__mark")).result).toBe("set");
      // What the page logs and throws is collected until cleared, in the shapes `agent-browser console` and `errors` give.
      await page.evaluate("console.error('fixture', 'error'); console.warn('careful'); setTimeout(() => { throw new Error('late') })");
      await page.evaluate("new Promise((r) => setTimeout(r, 50))");
      expect(page.console().filter((m) => m.text.startsWith("fixture") || m.text === "careful")).toEqual([
        { type: "error", text: "fixture error" },
        { type: "warning", text: "careful" },
      ]);
      expect(page.errors().map((e) => e.text)).toContainEqual(expect.stringContaining("Error: late"));
      page.clearConsole();
      page.clearErrors();
      expect([page.console(), page.errors()]).toEqual([[], []]);
      await page.set("dark");
      expect(await page.evaluate("matchMedia('(prefers-color-scheme: dark)').matches")).toBe(true);
      await page.set("light", [{ name: "prefers-reduced-transparency", value: "reduce" }]);
      expect(await page.evaluate("matchMedia('(prefers-reduced-transparency: reduce)').matches")).toBe(true);
    } finally {
      page.close();
    }
  },
  120_000,
);
