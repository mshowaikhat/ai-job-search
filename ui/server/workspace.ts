// Where one user's state lives. The CLI scripts and the UI server read and write
// through these paths only, so a test points both at a temp folder.
import { join } from "node:path";

export interface Workspace {
  // The repo whose .agents/skills, tracker CSV and job_scraper/ are used.
  repo: string;
  db: string;
  prefs: string;
  companies: string;
  // What the last "suggest companies" search found (suggestions.ts).
  suggestions: string;
  // The suggested companies and register-interest tasks the person skipped (skipped.ts).
  skipped: string;
  // When the app last looked for a newer version and what it found (update_notice.ts).
  updateNotice: string;
  seed: string;
  // The folder of the master CV and the CVs tailored from it (cv/store.ts).
  cv: string;
}

const REPO_ROOT = join(import.meta.dir, "..", "..");

export function workspace(repo = REPO_ROOT): Workspace {
  return {
    repo,
    db: join(repo, "profile", "jobs.db"),
    prefs: join(repo, "profile", "preferences.json"),
    companies: join(repo, "profile", "followed_companies.json"),
    suggestions: join(repo, "profile", "suggestions.json"),
    skipped: join(repo, "profile", "skipped.json"),
    updateNotice: join(repo, "profile", "update_notice.json"),
    // The seed ships with this code, whichever repo holds the user's files.
    seed: join(import.meta.dir, "..", "scripts", "suggest_seed.json"),
    cv: join(repo, "profile", "cv"),
  };
}
