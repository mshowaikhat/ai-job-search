// "Check for updates" on a copy whose own branch follows the person's fork while the edition is another remote: the fork
// never got the newer release, the edition's releases page says it is out, and the check must say so too. Every git
// folder is made on the spot, and the edition's GitHub address is sent to one of them, so nothing reaches the network:
// the releases page is a fake.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi, type ApiDeps, type UpdateCheck, type UpdateNotice } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { checkForUpdate, liveLookup, ownTag, type Lookup, type Release } from "../server/update_notice.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const EDITION_URL = "https://github.com/mshowaikhat/ai-job-search.git";
const RELEASE: Release = { tag: "saudi-v1.2.2", title: "AI Job Search, Saudi edition 1.2.2" };
const T0 = new Date("2026-12-04T09:00:00Z");

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The edition has released 1.2.1 and 1.2.2; the person's fork has only 1.2.1, and their copy is a clone of the fork
// whose main follows it. `editionAs` adds the edition as `upstream` under that address; null leaves it out.
function forkedCopy(editionAs: string | null = EDITION_URL) {
  const dir = tempDir("ksa-fork-");
  const [source, edition, fork, app] = ["source", "edition.git", "fork.git", "app"].map((name) => join(dir, name)) as [string, string, string, string];
  git(dir, "init", "-q", "--bare", "-b", "main", edition);
  git(dir, "init", "-q", "--bare", "-b", "main", fork);
  git(dir, "init", "-q", "-b", "main", source);
  for (const [key, value] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"], ["tag.gpgsign", "false"]] as const) git(source, "config", key, value);
  const commit = (file: string, message: string) => {
    writeFileSync(join(source, file), `${message}\n`);
    git(source, "add", ".");
    git(source, "commit", "-qm", message);
  };
  commit("a.txt", "chore(release): 1.2.1");
  git(source, "tag", "-a", "saudi-v1.2.1", "-m", "AI Job Search, Saudi edition 1.2.1");
  for (const remote of [edition, fork]) git(source, "push", "-q", "--follow-tags", remote, "main");
  commit("b.txt", "fix(inbox): say why a closed posting has no text");
  commit("c.txt", "chore(release): 1.2.2 version, release line and changelog");
  git(source, "tag", "-a", "saudi-v1.2.2", "-m", "AI Job Search, Saudi edition 1.2.2");
  git(source, "push", "-q", "--follow-tags", edition, "main");
  git(dir, "clone", "-q", "-c", "core.autocrlf=false", fork, app);
  if (editionAs !== null) {
    git(app, "remote", "add", "upstream", editionAs);
    git(app, "config", `url.${edition}.insteadOf`, editionAs);
  }
  return { app, edition };
}

// This copy as the app reads it, with the releases page saying `release` is the latest.
const forkLookup = (app: string, release: Release | null = RELEASE): Lookup => ({ ...liveLookup(app), latest: async () => release });

const refs = (app: string) => git(app, "for-each-ref", "--format=%(refname) %(objectname)");

function api(updates: Lookup) {
  const { ws, cleanup } = fixtureWorkspace();
  const made = createApi(ws, { ...fakeDeps(), updates } satisfies ApiDeps);
  cleanups.push(cleanup, () => made.close());
  const app = createApp({ api: made.routes });
  const call = async <T>(path: string, method = "GET") => (await (await app.request(`/api${path}`, { method })).json()) as T;
  return { ws, call };
}

test("a copy that follows a fork without the newer release is told the release is out, as the toast says", async () => {
  const { app } = forkedCopy();
  const before = { head: git(app, "rev-parse", "HEAD"), refs: refs(app) };
  // What the toast compares the release with: this copy's newest edition tag.
  expect(await ownTag(app)).toBe("saudi-v1.2.1");
  const { ws, call } = api(forkLookup(app));
  // The day's look was made a minute ago and found nothing; pressing the button looks again all the same.
  writeFileSync(ws.updateNotice, JSON.stringify({ checkedAt: new Date(Date.now() - 60_000).toISOString(), latest: null, told: null }));

  expect(await call<UpdateCheck>("/update/check", "POST")).toEqual({
    state: "newer", release: RELEASE, distance: { behind: 2, changes: ["1.2.2 version, release line and changelog", "Say why a closed posting has no text"] }, localChanges: false,
  });
  // Only the release's tag was fetched: no branch, no tag and no file of this copy changed.
  expect(git(app, "rev-parse", "HEAD")).toBe(before.head);
  expect(refs(app)).toBe(before.refs);
  expect(git(app, "status", "--porcelain")).toBe("");
  // The look is kept, and Settings has shown the release, so the toast does not say it again in this start of the app.
  expect(JSON.parse(readFileSync(ws.updateNotice, "utf8"))).toMatchObject({ latest: RELEASE });
  expect(await call<UpdateNotice>("/update/notice")).toEqual({ notice: null, known: RELEASE });
}, 60_000);

test("a newer release stays known until this copy has it", async () => {
  const { app } = forkedCopy();
  const { call } = api(forkLookup(app));
  await call("/update/check", "POST");
  expect((await call<UpdateNotice>("/update/notice")).known).toEqual(RELEASE);
  git(app, "fetch", "-q", "upstream", "tag", RELEASE.tag);
  git(app, "merge", "-q", "--ff-only", RELEASE.tag);
  expect(await call<UpdateNotice>("/update/notice")).toEqual({ notice: null, known: null });
  expect(await call<UpdateCheck>("/update/check", "POST")).toEqual({ state: "current" });
}, 60_000);

test("with no remote that is the edition, or one that cannot be reached, the release is still newer, without how far", async () => {
  const path = join(tempDir("ksa-notice-"), "update_notice.json");
  const alone = forkedCopy(null).app;
  expect(await checkForUpdate(path, forkLookup(alone), { tag: null }, T0)).toEqual({ state: "newer", release: RELEASE, distance: null, localChanges: false });
  // A fork on GitHub under another name is not the edition.
  git(alone, "remote", "add", "mine", "https://github.com/someone/ai-job-search.git");
  git(alone, "config", "url./no/such/place.insteadOf", "https://github.com/someone/");
  expect(await checkForUpdate(path, forkLookup(alone), { tag: null }, T0)).toMatchObject({ state: "newer", distance: null });
  const { app, edition } = forkedCopy();
  rmSync(edition, { recursive: true, force: true });
  expect(await checkForUpdate(path, forkLookup(app), { tag: null }, T0)).toEqual({ state: "newer", release: RELEASE, distance: null, localChanges: false });
}, 60_000);

test("the edition is found under its ssh address too", async () => {
  const { app } = forkedCopy("git@github.com:mshowaikhat/ai-job-search.git");
  const path = join(tempDir("ksa-notice-"), "update_notice.json");
  expect(await checkForUpdate(path, forkLookup(app), { tag: null }, T0)).toMatchObject({ state: "newer", distance: { behind: 2 } });
}, 60_000);

test("a changed tracked file is a local change, and a file marked for git to leave alone is not", async () => {
  const { app } = forkedCopy();
  const path = join(tempDir("ksa-notice-"), "update_notice.json");
  git(app, "update-index", "--skip-worktree", "a.txt");
  writeFileSync(join(app, "a.txt"), "A Made-up Person\n");
  expect(await checkForUpdate(path, forkLookup(app), { tag: null }, T0)).toMatchObject({ state: "newer", localChanges: false });
  git(app, "update-index", "--no-skip-worktree", "a.txt");
  expect(await checkForUpdate(path, forkLookup(app), { tag: null }, T0)).toMatchObject({ state: "newer", localChanges: true });
}, 60_000);

test("a copy as new as the release is current; no answer from the releases page, or no version here, is a check not made", async () => {
  const { app } = forkedCopy();
  const path = join(tempDir("ksa-notice-"), "update_notice.json");
  expect(await checkForUpdate(path, forkLookup(app, { tag: "saudi-v1.2.1", title: "same" }), { tag: null }, T0)).toEqual({ state: "current" });
  rmSync(path);
  expect(await checkForUpdate(path, forkLookup(app, null), { tag: null }, T0)).toEqual({ state: "unknown", why: "offline" });
  expect(existsSync(path)).toBe(false);
  const bare = tempDir("ksa-nogit-");
  expect(await checkForUpdate(path, forkLookup(bare), { tag: null }, T0)).toEqual({ state: "unknown", why: "no_version" });
  // A check that throws reads as one that could not reach the releases page.
  const { call } = api({ ...forkLookup(app), latest: async () => Promise.reject(new Error("getaddrinfo ENOTFOUND api.github.com")) });
  expect(await call<UpdateCheck>("/update/check", "POST")).toEqual({ state: "unknown", why: "offline" });
}, 60_000);
