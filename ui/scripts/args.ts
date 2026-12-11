// The command line of the setup scripts. /setup runs them through bunrun.cmd, which is cmd.exe: there an `&` outside
// quotes ends the command, and PowerShell drops the quotes around an argument with no space in it. So a URL with an `&`
// (a careers search such as ?location=x&page=2) travels as `@file`, a file holding it, and the commands the scripts print
// for the agent to run do the same.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";

// The options, or, for --help, the usage on stdout and exit 0; for an option the script does not take, the problem
// and the usage on stderr and exit 2, never a stack trace.
export function parseCli<T extends Omit<ParseArgsConfig, "args" | "strict">>(usage: string, config: T, args = process.argv.slice(2)) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    process.exit(0);
  }
  try {
    return parseArgs({ ...config, args, strict: true as const });
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${usage}`);
    process.exit(2);
  }
}

// A URL argument as given, or the URL in the file `@file` names (relative to the folder the script runs in). Null when
// it is not an http(s) address or the file cannot be read.
export function urlArg(value: string): string | null {
  let url = value.trim();
  if (url.startsWith("@")) {
    try {
      url = readFileSync(resolve(url.slice(1)), "utf8").replace(/^﻿/, "").trim();
    } catch {
      return null;
    }
  }
  return URL.canParse(url) && /^https?:\/\//i.test(url) ? url : null;
}

// Characters cmd.exe acts on outside quotes.
const CMD_SPECIAL = /[&|<>^%"]/;

// A URL as an argument of a printed command: in quotes when cmd.exe reads it as it is, else `@file`, with the URL
// written to a file in `dir` (named by the URL, so printing it again writes the same file).
export function cmdUrl(url: string, dir: string): string {
  if (!CMD_SPECIAL.test(url)) return `"${url}"`;
  const file = join(dir, `${createHash("sha256").update(url).digest("hex").slice(0, 12)}.txt`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${url}\n`, "utf8");
  return `@${relative(process.cwd(), file).replace(/\\/g, "/")}`;
}
