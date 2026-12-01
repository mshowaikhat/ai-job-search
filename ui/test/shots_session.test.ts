// A shots session whose agent-browser daemon is replaced mid-run must stop with the cause, never shoot a blank page.
import { expect, test } from "bun:test";
import { browserSession } from "../scripts/shots.ts";

// What agent-browser prints for a command, with `launched` true when that command started a browser.
const answer = (launched: boolean) => ({
  code: 0,
  stderr: "",
  stdout: JSON.stringify({ success: true, error: null, data: { result: "1", lifecycle: { launched, reused: !launched } } }),
});

test("the first command may launch the browser, a later one may not", async () => {
  const launches = [true, false, false, true];
  const ab = browserSession("shots-test", { exec: async () => answer(launches.shift()!) });
  await ab("open", "http://localhost/");
  await ab("eval", "1");
  await ab("eval", "1");
  await expect(ab("eval", "1")).rejects.toThrow("launched a new browser for shots-test");
});
