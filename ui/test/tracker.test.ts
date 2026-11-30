// The Tracker board's data: what it reads from job_search_tracker.csv, what a move writes back, and the routes over both.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { moveTracked, MoveRefused, TRACKER_HEADER } from "../scripts/tracker_write.ts";
import { createApi, type Application, type ApiErrorBody } from "../server/api.ts";
import { createApp } from "../server/app.ts";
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

describe("routes", () => {
  function setup() {
    const { ws, cleanup } = fixtureWorkspace({ tracker: [{ company: "Example Co", role: "Data Analyst", status: "drafted", daysAgo: 3 }] });
    const api = createApi(ws, fakeDeps());
    cleanups.push(cleanup, () => api.close());
    const app = createApp({ api: api.routes });
    const put = async (key: string, body: unknown) => {
      const res = await app.request(`/api/tracker/${key}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as Application & ApiErrorBody };
    };
    return { ws, app, put };
  }

  test("lists the board and writes a move to the CSV", async () => {
    const { ws, app, put } = setup();
    const listed = (await (await app.request("/api/tracker")).json()) as Application[];
    expect(listed.map((a) => [a.key, a.stage])).toEqual([["row-1", "drafted"]]);
    const moved = await put("row-1", { company: "Example Co", role: "Data Analyst", from: "drafted", to: "applied" });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ key: "row-1", stage: "applied", status: "applied" });
    expect(readFileSync(join(ws.repo, "job_search_tracker.csv"), "utf8")).toContain(",Data Analyst,,,applied,");
  });

  test("refuses an unknown status, a gone row and a changed one", async () => {
    const { put } = setup();
    expect((await put("row-1", { company: "Example Co", role: "Data Analyst", from: "drafted", to: "ended" })).status).toBe(400);
    expect((await put("row-2", { company: "Example Co", role: "Data Analyst", from: "drafted", to: "applied" })).body.code).toBe("not_found");
    expect((await put("row-1", { company: "Example Co", role: "Data Analyst", from: "offer", to: "hired" })).body.code).toBe("changed");
  });
});
