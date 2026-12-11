// The setup scripts' command lines, run as /setup runs them: --help, a wrong option, a URL with an & passed as @file,
// and the line per company on stderr.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdUrl, urlArg } from "../scripts/args.ts";
import { answerOf } from "../scripts/setup_companies.ts";

const UI = join(import.meta.dir, "..");
const script = (name: string, ...args: string[]) => spawnSync(process.execPath, [join("scripts", name), ...args], { cwd: UI, encoding: "utf8", windowsHide: true });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "setup-args-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("--help prints the usage and exits 0, and an option a script does not take is named with the usage, never a stack trace", () => {
  for (const name of ["setup_companies.ts", "setup_apply.ts"]) {
    const help = script(name, "--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("usage:");
    expect(help.stdout).toContain(`bun scripts/${name}`);
    const wrong = script(name, "--nope");
    expect(wrong.status).toBe(2);
    expect(wrong.stderr).toContain("--nope");
    expect(wrong.stderr).toContain("usage:");
    expect(wrong.stderr).not.toMatch(/TypeError|at .*\.ts:\d+/);
  }
});

test("a URL with characters cmd.exe acts on is printed as @file, and @file reads back the same URL", () => {
  const plain = "https://careers.example.com/jobs";
  expect(cmdUrl(plain, dir)).toBe(`"${plain}"`);
  const search = "https://careers.example.com/search/?locationsearch=Saudi%20Arabia&startrow=25";
  const arg = cmdUrl(search, dir);
  expect(arg).toStartWith("@");
  expect(arg).not.toContain("&");
  expect(urlArg(arg)).toBe(search);
  // The same URL is the same file.
  expect(cmdUrl(search, dir)).toBe(arg);
  expect(urlArg(plain)).toBe(plain);
  expect(urlArg("@does-not-exist.txt")).toBeNull();
  writeFileSync(join(dir, "bad.txt"), "not a url");
  expect(urlArg(`@${join(dir, "bad.txt")}`)).toBeNull();
});

test("the printed open and retry commands carry such a URL as @file", () => {
  const url = "https://careers.example.com/search/?q=&locationsearch=Riyadh";
  const out = answerOf(["Acme Sample"], [{ name: "Acme Sample", captcha: url, reason: "its careers page is behind a captcha" }], false, (u) => cmdUrl(u, dir));
  const { open, retry } = out.captcha[0]!;
  expect(open).toMatch(/--open-captcha @\S+$/);
  expect(retry).toMatch(/--visible-url @\S+ "Acme Sample"$/);
  expect(urlArg(open.split(" ").at(-1)!)).toBe(url);
  expect(`${open} ${retry}`).not.toContain("&");
});

test("--visible-url and --open-captcha refuse an @file that holds no URL, with words, not a crash", () => {
  writeFileSync(join(dir, "empty.txt"), "");
  for (const option of ["--open-captcha", "--visible-url"]) {
    const r = script("setup_companies.ts", "--root", dir, option, `@${join(dir, "empty.txt")}`, "Acme Sample");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("@<file>");
  }
});

test("each company is reported on stderr as it is done, and stdout stays the answer", () => {
  // A company the seed knows is found at once, with no search.
  const seed = JSON.parse(readFileSync(join(UI, "scripts", "suggest_seed.json"), "utf8")) as { name: string; careers_url?: string }[];
  const [a, b] = seed.filter((c) => c.careers_url).map((c) => c.name);
  const r = script("setup_companies.ts", "--root", dir, "--json", a!, b!);
  expect(r.status).toBe(0);
  expect(r.stderr.trim().split(/\r?\n/).sort()).toEqual([`[1/2] ${a}: found`, `[2/2] ${b}: found`].sort());
  expect(JSON.parse(r.stdout).follow.map((c: { name: string }) => c.name)).toEqual([a, b]);
});
