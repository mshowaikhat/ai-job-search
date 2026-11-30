import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// score_check imports its scorer dynamically from a copy of the repo, so the
// type checker never sees that import. A moved function broke it once.
test("score_check's dynamic import names exist in the module it loads", async () => {
  const src = readFileSync(join(import.meta.dir, "..", "scripts", "score_check.ts"), "utf8");
  const m = src.match(/const \{ ([^}]+) \} = await import\(join\(copy, "ui", ((?:"[^"]+", )*"[^"]+")\)\)/g) ?? [];
  expect(m.length).toBeGreaterThan(0);
  for (const line of m) {
    const [, names, parts] = line.match(/const \{ ([^}]+) \} = await import\(join\(copy, "ui", (.+)\)\)/)!;
    const path = join(import.meta.dir, "..", ...parts!.split(", ").map((p) => JSON.parse(p)));
    const mod = await import(path);
    for (const name of names!.split(",").map((n) => n.trim().split(":")[0]!.trim())) expect(typeof mod[name]).toBe("function");
  }
});
