// Drives headless agent-browser over a fixture page that breaks every rule the shots.ts page check enforces.
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { browserSession, checkPage } from "../scripts/shots.ts";

const FIXTURE = pathToFileURL(join(import.meta.dir, "fixtures", "shots-bad.html")).href;
const SESSION = `shots-scan-test-${process.pid}`;
const hasBrowser = Bun.which("agent-browser") !== null;
const ab = browserSession(SESSION);

afterAll(async () => {
  if (hasBrowser) await ab("close").catch(() => {});
});

test.skipIf(!hasBrowser)(
  "every page rule fires on the fixture",
  async () => {
    await ab("open", FIXTURE);
    await ab("set", "viewport", "720", "900");
    await ab("eval", "console.error('fixture console error')");
    const rules = new Set((await checkPage(ab, "fixture")).map((p) => p.rule));
    for (const rule of [
      "physical-property",
      "arabic-letter-spacing",
      "arabic-uppercase",
      "arabic-line-height",
      "row-fixed-height",
      "small-target",
      "tall-control",
      "band-wrap",
      "hard-clip",
      "heavy-weight",
      "small-text",
      "body-text-size",
      "horizontal-scroll",
      "mid-dot",
      "arabic-indic-digit",
      "latin-on-arabic",
      "bar-fade-short",
      "glass-off-surface",
      "glass-on-content",
      "glass-no-blur",
      "glass-no-fallback",
      "glass-no-progressive",
      "axe:color-contrast",
      "console-error",
    ]) {
      expect([...rules]).toContain(rule);
    }
  },
  120_000,
);
