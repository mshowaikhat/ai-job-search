// The tracker CSV as the Tracker reads and writes it: its rows, a move, a note, a row removed, and each one taken back.
// The routes over it are in tracked.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moveTracked, MoveRefused, noteTracked, removeDrafted, restoreRow, TRACKER_HEADER } from "../scripts/tracker_write.ts";
import { readApplications } from "../server/tracker.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const HEADER = TRACKER_HEADER.join(",");

function repoWith(csv: string): string {
  const repo = mkdtempSync(join(tmpdir(), "ksa-tracker-"));
  cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
  writeFileSync(join(repo, "job_search_tracker.csv"), csv);
  return repo;
}
const csvOf = (repo: string) => readFileSync(join(repo, "job_search_tracker.csv"), "utf8");

describe("reading", () => {
  test("no file is an empty board", () => {
    const repo = mkdtempSync(join(tmpdir(), "ksa-tracker-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    expect(readApplications(repo)).toEqual([]);
  });

  test("each row lands in its stage; final statuses, legacy spellings and unknown ones end", () => {
    const repo = repoWith(
      "﻿" +
        [
          "date,company,sector,role,role_type,channel,status,contact_person,fit_rating,notes,cv_file,cover_letter_file,source",
          "2026-11-20,Example Co,,Data Analyst,,,drafted,,,,,,",
          "2026-10-01,شركة مثال,,محلل بيانات,,,Applied,,,2026-10-15 recruiter replied; 2026-10-20 followed up,,,",
          "2026-09-01,Sample Bank,,Engineer,,,no response,,,,,,",
          ",,,,,,,,,,,,",
          "2026/9/5,Sample Health,,Nurse,,,ghosted,,,,,,",
        ].join("\r\n") +
        "\r\n",
    );
    const apps = readApplications(repo);
    expect(apps.map((a) => [a.key, a.stage, a.status])).toEqual([
      ["row-1", "drafted", "drafted"],
      ["row-2", "applied", "applied"],
      ["row-3", "ended", "no_response"],
      ["row-5", "ended", "ghosted"],
    ]);
    // The newest dated note is the last sign of life; a 13-column legacy row has no deadline.
    expect(apps[1]).toMatchObject({ company: "شركة مثال", role: "محلل بيانات", date: "2026-10-01", lastActivity: "2026-10-20", deadline: null });
    expect(apps[3]!.date).toBe("2026-09-05");
  });
});

describe("moving", () => {
  const rows = [HEADER, "2026-11-20,Example Co,Tech,Data Analyst,,email,drafted,,,,cv.tex,cover.tex,https://jobs.example.com/1,2026-12-10", "2026-10-01,Sample Bank,,Engineer,,,applied,,,a note,,,,"];

  test("a move rewrites only that row's status and notes, and sending a draft dates it today", () => {
    const repo = repoWith(rows.join("\r\n") + "\r\n");
    moveTracked(repo, { key: "row-1", company: "Example Co", role: "Data Analyst", from: "drafted", to: "applied" }, "2026-12-01");
    expect(csvOf(repo)).toBe(
      [HEADER, "2026-12-01,Example Co,Tech,Data Analyst,,email,applied,,,2026-12-01 moved to applied,cv.tex,cover.tex,https://jobs.example.com/1,2026-12-10", rows[2]].join("\r\n") + "\r\n",
    );
    moveTracked(repo, { key: "row-2", company: "Sample Bank", role: "Engineer", from: "applied", to: "no_response" }, "2026-12-01");
    expect(csvOf(repo).split("\r\n")[2]).toBe("2026-10-01,Sample Bank,,Engineer,,,no_response,,,a note; 2026-12-01 moved to no_response,,,,");
  });

  test("moving to the status a row already has writes nothing", () => {
    const repo = repoWith(rows.join("\n") + "\n");
    moveTracked(repo, { key: "row-2", company: "Sample Bank", role: "Engineer", from: "drafted", to: "applied" }, "2026-12-01");
    expect(csvOf(repo)).toBe(rows.join("\n") + "\n");
  });

  test("a row that changed or went elsewhere is refused, not overwritten", () => {
    const repo = repoWith(rows.join("\n") + "\n");
    const refused = (move: Parameters<typeof moveTracked>[1]) => {
      try {
        moveTracked(repo, move);
      } catch (e) {
        return e instanceof MoveRefused ? e.why : String(e);
      }
      return "written";
    };
    expect(refused({ key: "row-2", company: "Sample Bank", role: "Engineer", from: "interview", to: "offer" })).toBe("changed");
    expect(refused({ key: "row-2", company: "Example Co", role: "Engineer", from: "applied", to: "offer" })).toBe("gone");
    expect(refused({ key: "row-9", company: "Sample Bank", role: "Engineer", from: "applied", to: "offer" })).toBe("gone");
    expect(csvOf(repo)).toBe(rows.join("\n") + "\n");
  });
});

describe("notes, removing and undo", () => {
  const rows = [HEADER, "2026-11-20,Example Co,Tech,Data Analyst,,email,drafted,,,,cv.tex,cover.tex,https://jobs.example.com/1,2026-12-10", "2026-10-01,Sample Bank,,Engineer,,,applied,,,a note,,,,"];
  const bank = { key: "row-2", company: "Sample Bank", role: "Engineer", from: "applied" };
  const draft = { key: "row-1", company: "Example Co", role: "Data Analyst", from: "drafted" };

  test("a follow-up is written as /outcome counts it, an interview day is read back, and a note keeps its commas without splitting the row", () => {
    const repo = repoWith(rows.join("\n") + "\n");
    noteTracked(repo, bank, { kind: "followed_up" }, "2026-12-01");
    noteTracked(repo, bank, { kind: "interview", on: "2026-12-10" }, "2026-12-02");
    noteTracked(repo, bank, { kind: "note", text: 'Called, no answer; "try Sunday"' }, "2026-12-03");
    const line = csvOf(repo).split("\n")[2]!;
    expect(line).toBe(
      "2026-10-01,Sample Bank,,Engineer,,,applied,,,a note; followed up 2026-12-01; 2026-12-02 interview on 2026-12-10; 2026-12-03 Called\u201A no answer. 'try Sunday',,,,",
    );
    // The row still has every cell, for a reader that splits on commas as much as for a CSV parser.
    expect(line.split(",")).toHaveLength(HEADER.split(",").length);
    const app = readApplications(repo)[1]!;
    // The interview's own day is a plan, so it does not count as the last sign of life.
    expect(app).toMatchObject({ followUps: 1, interviewOn: "2026-12-10", lastActivity: "2026-12-03" });
    expect(app.history).toEqual([
      { date: null, kind: "note", text: "a note" },
      { date: "2026-12-01", kind: "followed_up" },
      { date: "2026-12-02", kind: "interview", on: "2026-12-10" },
      { date: "2026-12-03", kind: "note", text: "Called, no answer. 'try Sunday'" },
    ]);
  });

  test("only an application that was never sent can be removed, and Undo puts its line back where it was", () => {
    const text = rows.join("\r\n") + "\r\n";
    const repo = repoWith(text);
    expect(() => removeDrafted(repo, bank)).toThrow(MoveRefused);
    const change = removeDrafted(repo, draft);
    expect(csvOf(repo)).toBe([HEADER, rows[2]].join("\r\n") + "\r\n");
    restoreRow(repo, change);
    expect(csvOf(repo)).toBe(text);
  });

  test("Undo of a move restores the date and the notes exactly, and refuses a row that changed since", () => {
    const text = rows.join("\n") + "\n";
    const repo = repoWith(text);
    const moved = moveTracked(repo, { ...draft, to: "applied" }, "2026-12-01")!;
    restoreRow(repo, moved);
    expect(csvOf(repo)).toBe(text);

    const again = moveTracked(repo, { ...draft, to: "applied" }, "2026-12-01")!;
    noteTracked(repo, { ...draft, from: "applied" }, { kind: "note", text: "sent by email" }, "2026-12-01");
    const after = csvOf(repo);
    expect(() => restoreRow(repo, again)).toThrow(MoveRefused);
    expect(csvOf(repo)).toBe(after);
  });
});
