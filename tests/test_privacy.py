"""Behaviour of ui/scripts/privacy.py in throwaway git repos.

Each test builds an "upstream" template repo and a clone of it (remote named
`upstream`), copies the real script and registry in, and drives the script and
git the way a user would. Git runs with an empty global config so the
user's own hooksPath or autocrlf never leaks in.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
SCRIPTS = REPO / "ui" / "scripts"
PATHS = json.loads((SCRIPTS / "profile_paths.json").read_text(encoding="utf-8"))["paths"]
TEMPLATE = "# {path}\nname: [YOUR_NAME]\na\nb\nc\nd\ne\nfooter: v1\n"
PERSONAL_NAME = "name: Jane Doe"

CRASH_ON_MERGE = """
import os, runpy, subprocess, sys
real = subprocess.run
def run(cmd, *args, **kwargs):
    if list(cmd[:2]) == ["git", "merge"]:
        os._exit(9)
    return real(cmd, *args, **kwargs)
subprocess.run = run
sys.argv = [sys.argv[1], "update"]
runpy.run_path(sys.argv[0], run_name="__main__")
"""


def git(cwd, *args, check=True):
    result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if check and result.returncode != 0:
        raise AssertionError(f"git {args} failed: {result.stderr}")
    return result


class PrivacyRepoFixture(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        empty = self.tmp / "empty-gitconfig"
        empty.write_text("", encoding="utf-8")
        env = mock.patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": str(empty), "GIT_CONFIG_NOSYSTEM": "1"})
        env.start()
        self.addCleanup(env.stop)

        self.upstream = self.tmp / "upstream"
        self.upstream.mkdir()
        git(self.upstream, "init", "-b", "master")
        self.configure(self.upstream)
        (self.upstream / "ui" / "scripts").mkdir(parents=True)
        for name in ("privacy.py", "profile_paths.json"):
            shutil.copy(SCRIPTS / name, self.upstream / "ui" / "scripts" / name)
        (self.upstream / ".gitignore").write_text("profile/\n", encoding="utf-8")
        (self.upstream / "README.md").write_text("readme v1\n", encoding="utf-8")
        for path in PATHS:
            self.write(self.upstream / path, TEMPLATE.format(path=path))
        git(self.upstream, "add", "-A")
        git(self.upstream, "commit", "-m", "template")

        self.clone = self.tmp / "clone"
        git(self.tmp, "clone", "-o", "upstream", str(self.upstream), str(self.clone))
        self.configure(self.clone)

    @staticmethod
    def configure(repo):
        for key, value in (("user.name", "Test"), ("user.email", "test@example.com"), ("core.autocrlf", "false")):
            git(repo, "config", key, value)

    @staticmethod
    def write(path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf-8"))

    def read(self, path):
        return (self.clone / path).read_bytes().decode("utf-8")

    def privacy(self, *args):
        return subprocess.run(
            [sys.executable, str(self.clone / "ui" / "scripts" / "privacy.py"), *args],
            cwd=self.clone, capture_output=True, text=True,
        )

    def personalize(self):
        for path in PATHS:
            self.write(self.clone / path, TEMPLATE.format(path=path).replace("name: [YOUR_NAME]", PERSONAL_NAME))

    def upstream_edit(self, old, new):
        for path in PATHS:
            self.write(self.upstream / path, TEMPLATE.format(path=path).replace(old, new))
        git(self.upstream, "commit", "-am", f"template: {new}")

    def tags(self):
        out = git(self.clone, "ls-files", "-v", "--", *PATHS).stdout
        return {line[2:]: line[0] for line in out.splitlines()}

    def assert_all_protected(self):
        self.assertEqual(self.tags(), {path: "S" for path in PATHS})

    def assert_head_has_no_personal_data(self):
        for path in PATHS:
            self.assertNotIn("Jane", git(self.clone, "show", f"HEAD:{path}").stdout, path)

    def hooks_dir(self):
        return self.clone / ".git" / "hooks"


class ProtectTests(PrivacyRepoFixture):
    def test_protect_is_idempotent(self):
        first = self.privacy("protect")
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertIn("Protected CLAUDE.md", first.stdout)
        self.assert_all_protected()
        hooks = {name: (self.hooks_dir() / name).read_text() for name in ("pre-commit", "post-checkout", "post-merge")}

        second = self.privacy("protect")
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertNotIn("Protected", second.stdout.replace("Already protected", ""))
        self.assert_all_protected()
        for name, text in hooks.items():
            self.assertEqual((self.hooks_dir() / name).read_text(), text)

    def test_personal_edits_stay_out_of_status_add_all_and_commit_all(self):
        self.privacy("protect")
        self.personalize()
        self.assertEqual(git(self.clone, "status", "--porcelain").stdout, "")

        (self.clone / "README.md").write_text("readme edited\n", encoding="utf-8")
        git(self.clone, "add", "-A")
        git(self.clone, "commit", "-m", "readme")
        (self.clone / "README.md").write_text("readme edited again\n", encoding="utf-8")
        git(self.clone, "commit", "-am", "readme again")

        self.assertEqual(git(self.clone, "show", "--name-only", "--format=", "HEAD~1").stdout.split(), ["README.md"])
        self.assertEqual(git(self.clone, "show", "--name-only", "--format=", "HEAD").stdout.split(), ["README.md"])
        self.assert_head_has_no_personal_data()
        self.assertIn(PERSONAL_NAME, self.read("CLAUDE.md"))

    def test_respects_core_hooks_path(self):
        git(self.clone, "config", "core.hooksPath", "myhooks")
        self.assertEqual(self.privacy("protect").returncode, 0)
        self.assertTrue((self.clone / "myhooks" / "pre-commit").is_file())
        self.assertFalse((self.hooks_dir() / "pre-commit").exists())

    def test_foreign_pre_commit_hook_is_not_clobbered(self):
        foreign = "#!/bin/sh\necho someone else's hook\nexit 0\n"
        self.write(self.hooks_dir() / "pre-commit", foreign)

        result = self.privacy("protect")

        self.assertEqual(result.returncode, 1)
        self.assertIn("pre-commit", result.stderr)
        self.assertEqual((self.hooks_dir() / "pre-commit").read_text(), foreign)
        self.assertTrue((self.hooks_dir() / "post-merge").is_file())
        self.assert_all_protected()


class CheckTests(PrivacyRepoFixture):
    def test_check_passes_when_protected_and_fails_when_a_bit_is_missing(self):
        self.privacy("protect")
        self.assertEqual(self.privacy("check").returncode, 0)

        git(self.clone, "update-index", "--no-skip-worktree", "--", "cv/main_example.tex")
        result = self.privacy("check")

        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(result.stderr.strip().splitlines()), 1)
        self.assertIn("cv/main_example.tex", result.stderr)

    def test_check_staged_refuses_a_forced_stage_whatever_the_bit_says(self):
        self.privacy("protect")
        self.personalize()
        git(self.clone, "update-index", "--no-skip-worktree", "--", "CLAUDE.md")
        git(self.clone, "add", "CLAUDE.md")
        git(self.clone, "update-index", "--skip-worktree", "--", "CLAUDE.md")
        self.assertEqual(self.tags()["CLAUDE.md"], "S")

        self.assertEqual(self.privacy("check").returncode, 0)
        result = self.privacy("check", "--staged")

        self.assertEqual(result.returncode, 1)
        self.assertIn("CLAUDE.md is staged", result.stderr)

    def test_pre_commit_hook_blocks_the_commit(self):
        self.privacy("protect")
        self.personalize()
        head = git(self.clone, "rev-parse", "HEAD").stdout
        git(self.clone, "update-index", "--no-skip-worktree", "--", "CLAUDE.md")
        git(self.clone, "add", "CLAUDE.md")

        commit = git(self.clone, "commit", "-m", "oops", check=False)

        self.assertNotEqual(commit.returncode, 0)
        self.assertIn("CLAUDE.md", commit.stderr)
        self.assertEqual(git(self.clone, "rev-parse", "HEAD").stdout, head)


class UpdateTests(PrivacyRepoFixture):
    def setUp(self):
        super().setUp()
        self.assertEqual(self.privacy("protect").returncode, 0)
        self.personalize()

    def backups(self):
        return sorted((self.clone / "profile" / "backup").iterdir())

    def test_clean_merge_keeps_personal_edits_and_takes_the_template_change(self):
        self.upstream_edit("footer: v1", "footer: v2")

        result = self.privacy("update")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in PATHS:
            text = self.read(path)
            self.assertIn(PERSONAL_NAME, text)
            self.assertIn("footer: v2", text)
            self.assertNotIn("<<<<<<<", text)
            self.assertIn("footer: v2", git(self.clone, "show", f"HEAD:{path}").stdout)
        self.assertIn("Merged cleanly", result.stdout)
        self.assert_all_protected()
        self.assert_head_has_no_personal_data()
        self.assertEqual(git(self.clone, "status", "--porcelain").stdout, "")
        self.assertFalse((self.clone / "profile" / "update-journal.json").exists())

    def test_clean_merge_whatever_line_endings_the_personal_file_uses(self):
        for path in PATHS:
            data = (self.clone / path).read_bytes().replace(b"\r\n", b"\n")
            if path == PATHS[0]:
                data = data.replace(b"\n", b"\r\n")
            (self.clone / path).write_bytes(data)
        self.upstream_edit("footer: v1", "footer: v2")

        result = self.privacy("update")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in PATHS:
            data = (self.clone / path).read_bytes()
            self.assertNotIn(b"<<<<<<<", data)
            self.assertIn(b"footer: v2", data)
            self.assertEqual(b"\r\n" in data, path == PATHS[0])

    def test_conflict_leaves_markers_a_verified_backup_and_every_bit_set(self):
        personal = (self.clone / "CLAUDE.md").read_bytes()
        self.upstream_edit("name: [YOUR_NAME]", "name: [FULL_NAME]")

        result = self.privacy("update")

        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        text = self.read("CLAUDE.md")
        self.assertIn("<<<<<<<", text)
        self.assertIn(PERSONAL_NAME, text)
        self.assertIn("name: [FULL_NAME]", text)
        self.assertIn("CLAUDE.md", result.stdout)
        [backup] = self.backups()
        self.assertEqual(hashlib.sha256((backup / "CLAUDE.md").read_bytes()).digest(),
                         hashlib.sha256(personal).digest())
        self.assert_all_protected()
        self.assert_head_has_no_personal_data()

    def test_failed_merge_is_undone_and_personal_files_put_back(self):
        self.write(self.upstream / "README.md", "readme v2\n")
        git(self.upstream, "commit", "-am", "readme v2")
        (self.clone / "README.md").write_text("my uncommitted readme\n", encoding="utf-8")
        head = git(self.clone, "rev-parse", "HEAD").stdout

        result = self.privacy("update")

        self.assertEqual(result.returncode, 1)
        self.assertEqual(git(self.clone, "rev-parse", "HEAD").stdout, head)
        for path in PATHS:
            self.assertIn(PERSONAL_NAME, self.read(path))
        self.assert_all_protected()
        self.assertFalse((self.clone / "profile" / "update-journal.json").exists())

    def test_rerun_after_a_crash_with_bits_cleared_finishes_the_update(self):
        self.upstream_edit("footer: v1", "footer: v2")
        crasher = self.tmp / "crash_on_merge.py"
        crasher.write_text(CRASH_ON_MERGE, encoding="utf-8")

        crashed = subprocess.run(
            [sys.executable, str(crasher), str(self.clone / "ui" / "scripts" / "privacy.py")],
            cwd=self.clone, capture_output=True, text=True,
        )

        self.assertEqual(crashed.returncode, 9, crashed.stderr)
        self.assertNotIn("S", self.tags().values(), "the crash must land after the bits were cleared")
        self.assertNotIn(PERSONAL_NAME, self.read("CLAUDE.md"))

        rerun = self.privacy("update")

        self.assertEqual(rerun.returncode, 0, rerun.stdout + rerun.stderr)
        for path in PATHS:
            text = self.read(path)
            self.assertIn(PERSONAL_NAME, text)
            self.assertIn("footer: v2", text)
        self.assert_all_protected()
        self.assert_head_has_no_personal_data()
        self.assertEqual(len(self.backups()), 1)
        self.assertFalse((self.clone / "profile" / "update-journal.json").exists())


if __name__ == "__main__":
    unittest.main()
