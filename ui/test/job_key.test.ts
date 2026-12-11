import { expect, test } from "bun:test";
import { join } from "node:path";
import { makeKey } from "../server/db/job_key.ts";
import { PYTHON } from "../server/python.ts";

const CASES: [string | null, string, string][] = [
  ["Acme Corp", "SOC Analyst (L2)", ""],
  ["Ørsted", "Data Engineer", ""],
  ["Mærsk Straße", "C++ / C# Developer", ""],
  ["Deloitte", "Junior Cybersecurity Analyst (OT/IoT) and Infrastructure Security Specialist at Riyadh", ""],
  ["A Very Long Company Name That Keeps Going Past Forty Characters", "Engineer", ""],
  ["أرامكو السعودية", "مهندس بيانات", "https://jobs.example.sa/posting/12345678"],
  ["أرامكو السعودية", "مهندس بيانات", "https://jobs.example.sa/posting/abc"],
  ["شركة STC", "Data Analyst", ""],
  ["Sabic", "محلل بيانات AI", "https://jobs.example.sa/p/١٢٣٤٥٦٧"],
  ["Сбер AI", "Программист 1С", ""],
  [null, "Analyst", "https://example.com/1"],
  ["Acme", "", "https://example.com/careers/role-x"],
  ["Acme", "", ""],
  ["Développeur SA", "Développeur Python", ""],
];

// Starts Python, whose start-up alone can take seconds on a loaded Windows machine.
test("makeKey matches tools/job_key.py", () => {
  const code = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(join(import.meta.dir, "..", "..", "tools"))})`,
    "from job_key import make_key",
    "cases = json.loads(sys.stdin.buffer.read().decode('utf-8'))",
    "print(json.dumps([make_key(c, t, u) for c, t, u in cases]))",
  ].join("\n");
  const run = Bun.spawnSync([PYTHON, "-I", "-c", code], { windowsHide: true, stdin: Buffer.from(JSON.stringify(CASES)) });
  expect(run.stderr.toString()).toBe("");
  expect(CASES.map(([c, t, u]) => makeKey(c, t, u))).toEqual(JSON.parse(run.stdout.toString()));
}, 30000);
