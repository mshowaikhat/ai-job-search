// "Check for updates" on a copy whose own branch follows the person's fork while the edition is another remote: the fork
// never got the newer release, the edition's releases page says it is out, and the check must say so too. Every git
// folder is made on the spot, and the edition's GitHub address is sent to one of them, so nothing reaches the network.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkForUpdate } from "../server/settings.ts";
import { ownTag } from "../server/update_notice.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const EDITION_URL = "https://github.com/mshowaikhat/ai-job-search.git";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

// The edition has released 1.2.1 and 1.2.2; the person's fork has only 1.2.1, and their copy is a clone of the fork
// whose main follows it, with the edition added as `upstream` under its GitHub address.
function forkedCopy(editionAs = EDITION_URL) {
  const dir = mkdtempSync(join(tmpdir(), "ksa-fork-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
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
  commit("c.txt", "chore(release): 1.2.2");
  git(source, "tag", "-a", "saudi-v1.2.2", "-m", "AI Job Search, Saudi edition 1.2.2");
  git(source, "push", "-q", "--follow-tags", edition, "main");
  git(dir, "clone", "-q", fork, app);
  git(app, "remote", "add", "upstream", editionAs);
  git(app, "config", `url.${edition}.insteadOf`, editionAs);
  return { app, git: (...args: string[]) => git(app, ...args) };
}

test("a copy that follows a fork without the newer release is told the release is out, as the toast says", async () => {
  const { app } = forkedCopy();
  // What the toast compares the release with: this copy's newest edition tag.
  expect(await ownTag(app)).toBe("saudi-v1.2.1");
  expect(await checkForUpdate(app)).toMatchObject({ state: "newer", tag: "saudi-v1.2.2" });
}, 60_000);
