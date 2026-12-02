// Every process the app, its scripts and its tests start passes `windowsHide: true`. Without it, a child of a process
// that has no console of its own opens a console window that flashes on the Windows taskbar.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const UI = join(import.meta.dir, "..");
const SCANNED = ["server", "scripts", "test"].flatMap((dir) =>
  readdirSync(join(UI, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.split(/[\\/]/).includes("node_modules"))
    .map((f) => join(UI, dir, f))
    .filter((f) => f !== import.meta.path),
);

// The text of the call that starts at `open`, through its matching close paren.
function callText(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

function spawnsWithoutHide(src: string): string[] {
  const imported = /import\s*\{([^}]*)\}\s*from\s*["']node:child_process["']/.exec(src)?.[1];
  const names = (imported ?? "").split(",").map((n) => n.trim().split(/\s+as\s+/).pop()!).filter(Boolean);
  const call = new RegExp(`\\bBun\\.spawn(?:Sync)?\\(${names.length ? `|(?<![.\\w])(?:${names.join("|")})\\(` : ""}`, "g");
  const missing: string[] = [];
  for (const m of src.matchAll(call)) {
    const text = callText(src, m.index! + m[0].length - 1);
    if (!/\bwindowsHide:\s*true\b/.test(text)) missing.push(`${m[0]} at line ${src.slice(0, m.index).split("\n").length}`);
  }
  return missing;
}

test("a spawn without windowsHide is caught", () => {
  expect(spawnsWithoutHide(`Bun.spawn(["git"], { cwd })`)).toEqual(["Bun.spawn( at line 1"]);
  expect(spawnsWithoutHide(`import { spawnSync } from "node:child_process";\nspawnSync("taskkill", ["/F"]);`)).toEqual(["spawnSync( at line 2"]);
  expect(spawnsWithoutHide(`Bun.spawnSync([f(x)], { windowsHide: true })`)).toEqual([]);
});

test("every spawn hides its window", () => {
  const missing = SCANNED.flatMap((file) => {
    const src = readFileSync(file, "utf8");
    expect(/require\(["']node:child_process|import\s+\*\s+as\s+\w+\s+from\s+["']node:child_process/.test(src)).toBe(false);
    return spawnsWithoutHide(src).map((site) => `${relative(UI, file)}: ${site}`);
  });
  expect(missing).toEqual([]);
});
