// server/python.ts picks a working Python 3.10+ even when the first `python` on PATH is not one, as with the Microsoft
// Store alias, which exits 49 and prints nothing. The stand-in is a real program that exits 49, built with Bun, so the
// finder runs it exactly as it would run the alias.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { findPython, PYTHON } from "../server/python.ts";

const windows = process.platform === "win32";
const root = mkdtempSync(join(tmpdir(), "find-python-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stub = join(root, "stub");
mkdirSync(stub);
const entry = join(root, "exit49.ts");
writeFileSync(entry, "process.exit(49)");
const names = windows ? ["python.exe", "py.exe", "python3.exe"] : ["python3", "python"];
for (const name of names) {
  expect(Bun.spawnSync([process.execPath, "build", "--compile", "--outfile", join(stub, name), entry], { windowsHide: true }).success).toBe(true);
}
expect(Bun.spawnSync([join(stub, names[0]!), "-c", "pass"], { windowsHide: true }).exitCode).toBe(49);

// Home folders with no Python in them, so only PATH can supply one.
const empty = join(root, "home");
mkdirSync(empty);
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
const homes = { ...base, HOME: empty, USERPROFILE: empty, LOCALAPPDATA: empty, ProgramFiles: empty, ProgramData: empty, CONDA_PREFIX: empty };
const real = findPython();

test.skipIf(!real)("a PATH whose first python exits 49 gets the working Python behind it", () => {
  expect(findPython({ ...homes, PATH: [stub, dirname(real!)].join(delimiter) })).toBe(real);
  expect(PYTHON).toBe(real!);
});

// macOS and Linux also look in fixed folders such as /usr/local/bin, which this test cannot empty.
test.skipIf(!windows)("with only the stand-in to run, there is no Python, so callers can say what to install", () => {
  expect(findPython({ ...homes, PATH: stub })).toBeNull();
});
