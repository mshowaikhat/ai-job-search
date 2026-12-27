// Whether /setup has finished, read from profile/setup.json, which only `setup_apply.ts --finish` writes. Other files
// in profile/ are no signal: the profile overlay copies a template there the first time anything reads it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Workspace } from "./workspace.ts";

export type SetupState = "needed" | "done";

export interface SetupMarker {
  version: 1;
  // The question ids answered so far (setup_questions.ts), in the order they were first saved.
  answered: string[];
  // setup_apply.ts takes each answer out of the answers file once it is applied. Absent in a marker an older version
  // wrote, whose file still holds every answer it ever got.
  answersTaken?: true;
  // The language the user picked for the app and the setup chat.
  language?: "en" | "ar";
  // Answers the app's preferences cannot hold yet, kept so a later setup run can write them.
  pending?: Record<string, unknown>;
  // The companies the user named that setup did not follow, each with the reason. "What's new" (whats_new.ts) reads it.
  notFollowed?: { name: string; reason: string }[];
  // When setup finished (ISO 8601). Absent while setup is under way.
  completedAt?: string;
}

export const markerPath = (ws: Pick<Workspace, "prefs">) => join(dirname(ws.prefs), "setup.json");

// A missing, unreadable or malformed marker reads as no marker: setup runs again and rewrites it.
export function readMarker(path: string): SetupMarker | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Partial<SetupMarker>;
  if (m.version !== 1 || !Array.isArray(m.answered) || !m.answered.every((a) => typeof a === "string")) return null;
  return {
    version: 1,
    answered: m.answered,
    ...(m.answersTaken === true ? { answersTaken: true as const } : {}),
    ...(m.language === "en" || m.language === "ar" ? { language: m.language } : {}),
    ...(typeof m.pending === "object" && m.pending !== null ? { pending: m.pending } : {}),
    ...(Array.isArray(m.notFollowed) ? { notFollowed: m.notFollowed.filter((n): n is { name: string; reason: string } => typeof n?.name === "string" && typeof n.reason === "string").map(({ name, reason }) => ({ name, reason })) } : {}),
    ...(typeof m.completedAt === "string" ? { completedAt: m.completedAt } : {}),
  };
}

export const setupState = (ws: Pick<Workspace, "prefs">): SetupState => (readMarker(markerPath(ws))?.completedAt ? "done" : "needed");

// The app's language, one choice for the page, the launcher (start.ps1) and the scheduled check: Settings saves it
// here, where /setup put it. Before setup has written the marker there is nothing to save it in, and it says so.
export function saveLanguage(path: string, language: "en" | "ar"): boolean {
  if (!readMarker(path)) return false;
  // Every key the marker holds is kept, read as written: only the language changes.
  const raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")) as Record<string, unknown>;
  if (raw.language === language) return true;
  writeFileSync(path, `${JSON.stringify({ ...raw, language }, null, 2)}
`);
  return true;
}
