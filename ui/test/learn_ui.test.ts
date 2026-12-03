// The words the screens give learning: the reasons a removal offers, and where a rule says it came from.
import { expect, test } from "bun:test";
import { MAX_REASONS, removeReasons } from "../src/inbox/model.ts";
import { evidenceKey } from "../src/prefs/model.ts";

const job = (title: string, more: Partial<Parameters<typeof removeReasons>[0]> = {}): Parameters<typeof removeReasons>[0] => ({
  title, company: "Example Co", location: "Jeddah", tier: "maybe", workMode: null, employmentType: null, ...more,
});
const ANY = { experience: [], places: [], employmentTypes: [] };
const reasons = (...args: Parameters<typeof removeReasons>) => removeReasons(...args).map((r) => r.key);

test("a removal offers at most three reasons, each true of the job", () => {
  expect(reasons(job("Senior Presales Engineer"), ANY, [])).toEqual(["reason.role_type", "reason.senior", "reason.company"]);
  expect(reasons(job("Graduate Analyst"), ANY, [])).toEqual(["reason.role_type", "reason.junior", "reason.company"]);
  expect(reasons(job("Report Writer", { company: null, employmentType: "contract" }), ANY, [])).toEqual(["reason.role_type", "reason.location", "reason.job_type"]);
  expect(removeReasons(job("Senior Presales Engineer", { employmentType: "contract" }), ANY, []).length).toBe(MAX_REASONS);
});

test("a removal never offers a reason the person's own choices contradict", () => {
  // One of their roles, a level they chose, a company they follow, a place they listed, a type they chose.
  const own = job("Senior Data Analyst", { tier: "on_target", employmentType: "contract" });
  expect(reasons(own, { experience: ["senior"], places: ["Jeddah"], employmentTypes: ["contract"] }, ["example co"])).toEqual([]);
  // A remote job has no place to be wrong about, and full time is never what sets a job apart.
  expect(reasons(job("Writer", { company: null, workMode: "remote", employmentType: "full_time" }), ANY, [])).toEqual(["reason.role_type"]);
});

test("a rule says where it came from only when that is still true", () => {
  const one = [{ id: "a", title: "Presales Engineer", company: null, note: null }];
  expect(evidenceKey({ origin: "app", evidence: one })).toEqual({ key: "prefs.learned.from.app", counted: true });
  expect(evidenceKey({ origin: "ai", evidence: one })).toEqual({ key: "prefs.learned.from.ai", counted: true });
  expect(evidenceKey({ origin: "app", evidence: [] })).toBeNull();
  expect(evidenceKey({ origin: "you", evidence: one })).toEqual({ key: "prefs.learned.from.you", counted: false });
  expect(evidenceKey({ origin: "you", evidence: [] })).toEqual({ key: "prefs.learned.from.youAlone", counted: false });
});
