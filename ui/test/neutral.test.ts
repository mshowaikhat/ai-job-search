// What a score says about the candidate: always "you", never a guessed gender. The prompt asks for it, and code checks
// every reason that comes back, in English and in Arabic.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getScore, open, upsertJob } from "../server/db/index.ts";
import { neutral } from "../server/scoring/neutral.ts";
import { parseBatch, scoreJobs, type BatchRunner, type Gate } from "../server/scoring/score.ts";

const rules = readFileSync(join(import.meta.dir, "..", "server", "scoring", "rules.md"), "utf8");

describe("the scorer prompt", () => {
  test("addresses the candidate as you and tells the scorer never to infer a gender, in English and in Arabic", () => {
    expect(rules).toContain('write "you" and "your"');
    expect(rules).toMatch(/never "he", "she", "him", "his", "her" or "the candidate"/);
    expect(rules).toMatch(/Never infer or guess a gender/);
    // Arabic: the possessive suffix, noun phrases, and no gendered word for the candidate.
    expect(rules).toContain("خبرتك");
    expect(rules).toContain("المرشح");
    expect(rules).toMatch(/noun phrase/);
  });

  test("its own examples use no third-person pronoun and no gendered Arabic verb for the candidate", () => {
    expect(rules.replace(/"he", "she", "him", "his", "her"/, "")).not.toMatch(/\b(he|she|him|his|hers?|himself|herself)\b/i);
    // The Arabic example is a noun phrase, not "التي تستخدمها" (a verb that is masculine unless it is rewritten).
    expect(rules).not.toContain("تستخدمها");
  });
});

describe("neutral: a reason that speaks of the candidate in the third person", () => {
  test.each([
    ["Strong match for his work with SQL", "Strong match for your work with SQL"],
    ["He may no longer count as a current student", "You may no longer count as a current student"],
    ["She has five years of Python", "You have five years of Python"],
    ["He was a student until 2026", "You were a student until 2026"],
    ["Matches her projects in data", "Matches your projects in data"],
    ["Fits him well", "Fits you well"],
    ["Builds on his own tools and hers", "Builds on your own tools and yours"],
    ["He doesn't have a degree yet", "You don't have a degree yet"],
  ])("%s", (said, put) => {
    expect(neutral(said, "en")).toBe(put);
  });

  test("a reason already in the second person is left as it is", () => {
    for (const text of ["Matches your projects", "Asks for the SQL you use daily", "Employer names their own stack"]) expect(neutral(text, "en")).toBe(text);
  });

  test("a pronoun that cannot be made 'you' without a new verb is refused, with what was found", () => {
    expect(() => neutral("He needs two more years", "en")).toThrow(/third person \("He"\)/);
    expect(() => neutral("Tell her about it", "en")).toThrow(/"her"/);
    expect(() => neutral("The candidate lacks a degree", "en")).toThrow(/the candidate/);
  });

  test("Arabic: a noun that names the candidate as masculine or feminine is refused; the possessive suffix is fine", () => {
    expect(neutral("يناسب خبرتك في تحليل البيانات", "ar")).toBe("يناسب خبرتك في تحليل البيانات");
    expect(neutral("عدد المتقدمين 46", "ar")).toBe("عدد المتقدمين 46");
    expect(() => neutral("المرشح يملك خبرة جيدة", "ar")).toThrow(/المرشح/);
    expect(() => neutral("المتقدمة غير مؤهلة", "ar")).toThrow(/المتقدمة/);
  });
});

const scored = (key: string, over: object = {}) => ({
  key, status: "scored", scores: { technical: 80, experience: 70, behavioral: 60, career: 90 },
  location_verdict: "PASS", language_gate: "PASS", language_note: null, deadline: null,
  strengths: [{ en: "Matches your SQL work", ar: "يناسب خبرتك في SQL" }], gaps: [{ en: "No retail domain", ar: "لا خبرة في التجزئة" }],
  summary: "A data role that fits your profile.", ...over,
});

describe("a returned score", () => {
  test("is rewritten to 'you' where that is safe, in the summary, the strengths and the gaps", () => {
    const parsed = parseBatch(
      { results: [scored("1", { summary: "A data role. It matches his work.", strengths: [{ en: "Matches his SQL work", ar: "يناسب خبرتك" }], gaps: [{ en: "He may not count as a student", ar: "لا خبرة" }] })] },
      ["1"], "en",
    );
    expect(parsed.get("1")).toMatchObject({ status: "scored", summary: "A data role. It matches your work.", strengths: ["Matches your SQL work"], gaps: ["You may not count as a student"] });
  });

  test("is invalid when a pronoun cannot be fixed, so the job is tried again rather than shown", () => {
    const parsed = parseBatch({ results: [scored("1", { summary: "He needs more years. A data role." })] }, ["1"], "en");
    expect(parsed.get("1")).toMatchObject({ status: "invalid", error: expect.stringContaining("third person") });
  });

  test("an Arabic reason that names the candidate in the masculine is invalid", () => {
    const bad = parseBatch({ results: [scored("1", { summary: "دور في البيانات.", strengths: [{ en: "SQL", ar: "المرشح يعرف SQL" }] })] }, ["1"], "en");
    expect(bad.get("1")).toMatchObject({ status: "invalid", error: expect.stringContaining("المرشح") });
  });

  test("a pronoun in the answer never reaches the stored score", async () => {
    const store = open(":memory:");
    const id = upsertJob(store, {
      source: "fixture", url: "https://jobs.example.com/1", company: "Example Co", title: "Data Analyst", location: "Riyadh", postedAt: "2026-11-20",
      description: "We are hiring a data analyst to build dashboards in SQL. ".repeat(10),
    }).id;
    const gate: Gate = (text, out) => (writeFileSync(out, text), { verdict: "clean" });
    const runner: BatchRunner = async ({ input }) => ({
      answer: { results: JSON.parse(input).jobs.map((j: { key: string }) => scored(j.key, { summary: "It matches his work.", strengths: [{ en: "Fits his SQL work", ar: "يناسب خبرتك" }] })) },
      usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null },
    });
    await scoreJobs(store, { choice: { runtime: "claude", model: "haiku", effort: null }, runner, gate, lang: "en", rubric: "R" });
    expect(getScore(store, id)?.reasons).toEqual(["Fits your SQL work"]);
  });
});
