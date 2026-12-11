// The one place the app picks the Python it runs. Every spawn of a Python tool uses PYTHON from here, and
// scripts/lint_ui.ts fails on a Python command named anywhere else in ui/.
//
// The first `python` on PATH is not always a Python: on Windows it can be the Microsoft Store alias in WindowsApps,
// which exits 49 and prints nothing. So each candidate runs a check that prints sys.executable and passes only on
// 3.10 or newer, and PYTHON is the path that check printed. The order is install.ps1's Find-Python, so the app runs
// the Python the installer put pypdf into: every python on PATH, then `py -3`, then every python3, then the usual
// install folders (uv's first, where install.ps1 puts Python). On macOS and Linux it is python3, then python, then
// the usual folders, which a desktop app's short PATH can miss.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

type Env = Record<string, string | undefined>;

const CHECK = "import sys; print(sys.executable); sys.exit(sys.version_info < (3, 10))";
// The Store alias, and the separate Store Python it starts, which has none of the packages install.ps1 added.
const STORE = /[\\/]WindowsApps[\\/]/i;

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

// `base\prefix*\rest`, newest first, as install.ps1's Get-Places sorts them.
function places(base: string | undefined, prefix: string, rest: string): string[] {
  if (!base || !existsSync(base)) return [];
  if (!prefix) return [join(base, rest)];
  return readdirSync(base)
    .filter((d) => d.toLowerCase().startsWith(prefix.toLowerCase()))
    .sort()
    .reverse()
    .map((d) => join(base, d, rest));
}

function* candidates(env: Env, windows: boolean): Generator<string[]> {
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const onPath = (name: string) => dirs.map((d) => join(d, windows ? `${name}.exe` : name));
  if (windows) {
    for (const exe of onPath("python")) yield [exe];
    for (const exe of onPath("py")) yield [exe, "-3"];
    for (const exe of onPath("python3")) yield [exe];
    const home = env.USERPROFILE, local = env.LOCALAPPDATA, data = env.ProgramData;
    for (const exe of [
      join(home ?? "", ".local", "bin", "python.exe"),
      ...places(local && join(local, "Programs", "Python"), "Python3", "python.exe"),
      ...places(env.ProgramFiles, "Python3", "python.exe"),
      ...places(env.CONDA_PREFIX, "", "python.exe"),
      ...[home, local, data].flatMap((b) => ["miniconda3", "anaconda3", "miniforge3"].flatMap((d) => places(b, "", join(d, "python.exe")))),
    ]) yield [exe];
  } else {
    for (const exe of [...onPath("python3"), ...onPath("python")]) yield [exe];
    for (const exe of [
      join(env.HOME ?? "", ".local", "bin", "python3"),
      "/opt/homebrew/bin/python3",
      "/usr/local/bin/python3",
      ...places(env.CONDA_PREFIX, "", join("bin", "python3")),
    ]) yield [exe];
  }
}

// The path of the first Python 3.10+ in that order, or null when there is none.
export function findPython(env: Env = process.env, windows = process.platform === "win32"): string | null {
  const tried = new Set<string>();
  for (const argv of candidates(env, windows)) {
    const key = argv.join(" ").toLowerCase();
    if (tried.has(key) || !isFile(argv[0]!) || STORE.test(argv[0]!)) continue;
    tried.add(key);
    // UTF-8 on the pipe, as every other Python spawn of the app: a path in a user folder named in Arabic letters does
    // not fit Windows' legacy code page, and printing it would fail.
    const r = spawnSync(argv[0]!, [...argv.slice(1), "-c", CHECK], { env: { ...env, PYTHONIOENCODING: "utf-8" }, encoding: "utf8", windowsHide: true, timeout: 15_000 });
    const exe = r.status === 0 ? r.stdout.trim().split(/\r?\n/).at(-1)?.trim() : undefined;
    if (exe && isFile(exe) && !STORE.test(exe)) return exe;
  }
  return null;
}

// With no Python found, the plain name, so the failure reads as it did before this finder.
export const PYTHON: string = findPython() ?? (process.platform === "win32" ? "python" : "python3");
