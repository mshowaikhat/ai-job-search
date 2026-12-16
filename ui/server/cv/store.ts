// The CV read from the profile and each job's own, under profile/cv/: the user's own data, which git ignores and the
// commit check refuses. Files are replaced whole, so a crash never leaves half a CV.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Workspace } from "../workspace.ts";
import { normalizeCv, type Cv, type CvRecord } from "./model.ts";

// What a change was made to is not there any more: another tab, or the person, changed it since.
export class CvChanged extends Error {}
// The file is there and cannot be read as a CV. Never treated as "no CV yet", which the next save would write over.
export class BadCvFile extends Error {}

const profilePath = (ws: Workspace) => join(ws.cv, "profile.json");
// A job's id is a name from a web page's data, so the file is named by its hash.
const recordPath = (ws: Workspace, key: string) => join(ws.cv, "jobs", `${createHash("sha256").update(key).digest("hex").slice(0, 24)}.json`);

function write(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, path);
}

function read(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) return raw as Record<string, unknown>;
  } catch {}
  throw new BadCvFile(`${path} cannot be read`);
}

// The CV the AI read from the profile, and the hash of the text it read.
export type ProfileCv = { hash: string; cv: Cv };
export function loadProfileCv(ws: Workspace): ProfileCv | null {
  const raw = read(profilePath(ws));
  return raw && typeof raw.hash === "string" ? { hash: raw.hash, cv: normalizeCv(raw.cv) } : null;
}
export const saveProfileCv = (ws: Workspace, kept: ProfileCv) => write(profilePath(ws), kept);

export function loadRecord(ws: Workspace, key: string): CvRecord | null {
  const raw = read(recordPath(ws, key));
  return raw?.v === 2 && raw.key === key ? (raw as unknown as CvRecord) : null;
}

// How many steps back Undo can go.
const KEPT = 20;
export function saveRecord(ws: Workspace, record: CvRecord): CvRecord {
  const next = { ...record, history: record.history.slice(-KEPT) };
  write(recordPath(ws, record.key), next);
  return next;
}
