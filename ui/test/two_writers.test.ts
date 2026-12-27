// The app and another program (a scheduled check, an agent's command) write to the same jobs file at the same time.
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyStore, getStatus, open, setStatus, upsertJob } from "../server/db/index.ts";

const folders: string[] = [];
const newPath = () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-two-writers-"));
  folders.push(dir);
  return join(dir, "jobs.db");
};
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const aJob = { source: "test", url: "https://jobs.example.com/1", title: "Analyst", company: "Example Co", location: "Riyadh" };

test("Save and opening the file never fail while another program writes without a pause", async () => {
  const path = newPath();
  const other = Bun.spawn([process.execPath, join(import.meta.dir, "writer_program.ts"), path, "3000"], { stdout: "pipe", stderr: "inherit", windowsHide: true });
  // Both open a file that is not there yet at about the same moment.
  const store = open(path);
  const { id } = upsertJob(store, aJob);
  const errors: string[] = [];
  let clicks = 0;
  while (other.exitCode === null) {
    clicks++;
    try {
      setStatus(store, id, clicks % 2 ? "saved" : "new");
      open(path).db.close();
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
    await Bun.sleep(10);
  }
  expect(errors).toEqual([]);
  expect(getStatus(store, id)).toBe(clicks % 2 ? "saved" : "new");
  store.db.close();
  const theirs = JSON.parse((await new Response(other.stdout).text()).trim().split("\n").at(-1)!) as { writes: number; errors: string[] };
  expect(theirs.errors).toEqual([]);
  // Neither starved the other.
  expect(clicks).toBeGreaterThan(10);
  expect(theirs.writes).toBeGreaterThan(10);
}, 20_000);

test("a copy taken while the app runs holds what was just saved, and opens by itself", () => {
  const path = newPath();
  const store = open(path);
  const { id } = upsertJob(store, aJob);
  setStatus(store, id, "saved");
  // Still in jobs.db-wal: the app has not closed the file.
  const to = join(path, "..", "copy", "jobs.db");
  copyStore(path, to);
  const copy = new Database(to, { readonly: true });
  expect(copy.query("SELECT status FROM job_status WHERE job_id = ?").get(id)).toEqual({ status: "saved" });
  copy.close();
  store.db.close();
});
