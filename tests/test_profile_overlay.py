"""ui/scripts/profile_overlay.py keeps personal data out of tracked files.

/setup used to write the candidate's real profile into tracked files. The hook
redirects every Read/Edit/Write of a registered path to a gitignored copy under
profile/, so upstream commands keep their paths while the data never reaches git.
These tests pipe real hook JSON into the script inside a throwaway git repo.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT_DIR = REPO / "ui" / "scripts"
REGISTRY = json.loads((SCRIPT_DIR / "profile_overlay.json").read_text(encoding="utf-8"))
CV = "cv/main_example.tex"


def git(cwd, *args):
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=cwd, capture_output=True, text=True, check=True,
    ).stdout.strip()


class OverlayRepo(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        for rel in [*REGISTRY["paths"], ".gitignore"]:
            (self.tmp / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(REPO / rel, self.tmp / rel)
        shutil.copytree(SCRIPT_DIR, self.tmp / "ui" / "scripts")
        git(self.tmp, "init", "-q")
        git(self.tmp, "add", "-A")
        git(self.tmp, "commit", "-q", "-m", "init")
        self.profile = self.tmp / REGISTRY["root"]

    def run_hook(self, mode, stdin):
        env = {**os.environ, "CLAUDE_PROJECT_DIR": str(self.tmp)}
        result = subprocess.run(
            [sys.executable, str(self.tmp / "ui" / "scripts" / "profile_overlay.py"), mode],
            input=stdin, capture_output=True, text=True, encoding="utf-8", env=env,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def pretool(self, tool, file_path, **extra):
        event = {"tool_name": tool, "tool_input": {"file_path": file_path, **extra},
                 "cwd": str(self.tmp)}
        return self.run_hook("pretooluse", json.dumps(event))

    def redirected(self, out):
        hso = json.loads(out)["hookSpecificOutput"]
        self.assertEqual(hso["hookEventName"], "PreToolUse")
        self.assertNotIn("permissionDecision", hso)
        return hso["updatedInput"]

    def test_first_read_copies_and_redirects(self):
        updated = self.redirected(self.pretool("Read", str(self.tmp / CV), limit=5))
        target = self.profile / CV
        self.assertEqual(Path(updated["file_path"]), target.resolve())
        self.assertEqual(updated["limit"], 5)
        self.assertEqual(target.read_bytes(), (self.tmp / CV).read_bytes())

    def test_second_access_does_not_recopy(self):
        self.pretool("Read", CV)
        (self.profile / CV).write_text("real data", encoding="utf-8")
        updated = self.redirected(self.pretool("Read", CV))
        self.assertEqual(Path(updated["file_path"]), (self.profile / CV).resolve())
        self.assertEqual((self.profile / CV).read_text(encoding="utf-8"), "real data")

    def test_edit_and_write_redirect(self):
        edit = self.redirected(self.pretool("Edit", "CLAUDE.md", old_string="a", new_string="b"))
        self.assertEqual(Path(edit["file_path"]), (self.profile / "CLAUDE.md").resolve())
        self.assertEqual(edit["old_string"], "a")
        path = ".claude/skills/job-scraper/search-queries.md"
        write = self.redirected(self.pretool("Write", path, content="x"))
        self.assertEqual(Path(write["file_path"]), (self.profile / path).resolve())
        self.assertEqual(write["content"], "x")

    @unittest.skipUnless(sys.platform == "win32", "backslashes and case folding are Windows path rules")
    def test_windows_separators_and_case_match(self):
        path = str(self.tmp / ".claude" / "skills" / "job-application-assistant"
                   / "01-candidate-profile.md").replace("/", "\\")
        updated = self.redirected(self.pretool("Read", path.replace("candidate", "CANDIDATE")))
        self.assertTrue(updated["file_path"].endswith("01-candidate-profile.md"))

    def test_unlisted_and_profile_paths_print_nothing(self):
        self.assertEqual(self.pretool("Read", "README.md"), "")
        self.assertEqual(self.pretool("Read", str(self.tmp / ".gitignore")), "")
        self.pretool("Read", CV)
        self.assertEqual(self.pretool("Edit", str(self.profile / CV)), "")

    def test_other_tools_print_nothing(self):
        self.assertEqual(self.pretool("Glob", CV), "")

    def test_malformed_stdin_exits_silently(self):
        for stdin in ["", "not json", "[1, 2]", '{"tool_name": "Read"}']:
            self.assertEqual(self.run_hook("pretooluse", stdin), "")
        self.assertFalse(self.profile.exists())

    def test_base_records_tracked_blob(self):
        self.pretool("Read", CV)
        self.pretool("Read", "CLAUDE.md")
        base = json.loads((self.profile / ".base.json").read_text(encoding="utf-8"))
        self.assertEqual(base, {
            CV: git(self.tmp, "rev-parse", f"HEAD:{CV}"),
            "CLAUDE.md": git(self.tmp, "rev-parse", "HEAD:CLAUDE.md"),
        })

    def test_profile_folder_is_ignored_by_git(self):
        self.pretool("Read", CV)
        git(self.tmp, "check-ignore", "-q", f"{REGISTRY['root']}/{CV}")
        self.assertEqual(git(self.tmp, "status", "--porcelain"), "")

    def test_session_start_prints_only_with_profile(self):
        self.assertEqual(self.run_hook("session-start", "{}"), "")
        self.profile.mkdir()
        (self.profile / "CLAUDE.md").write_text("Name: Real Person\n", encoding="utf-8")
        out = self.run_hook("session-start", "{}")
        self.assertIn("placeholder template", out)
        self.assertIn("Read profile/CLAUDE.md", out)

    def test_session_start_injects_a_short_summary_not_the_file(self):
        self.profile.mkdir()
        body = (
            "# Job Application Assistant for Layla Al Example\n\n## Candidate Profile\n\n"
            "- **Location:** Riyadh, Saudi Arabia\n- **Status:** New graduate\n"
            "- **Work authorization:** Saudi Arabia: citizen\n"
            + "- Filler line that stands for the rest of a 14 KB profile.\n" * 400
        )
        (self.profile / "CLAUDE.md").write_text(body, encoding="utf-8")
        out = self.run_hook("session-start", "{}")
        self.assertLess(len(out), 2500)
        self.assertGreater(len(body), 14000)
        self.assertIn("Layla Al Example", out)
        self.assertIn("- **Location:** Riyadh, Saudi Arabia", out)
        self.assertIn("- **Work authorization:** Saudi Arabia: citizen", out)
        self.assertNotIn("Filler line", out)


class TestRegistry(unittest.TestCase):
    def test_paths_exist_in_repo(self):
        self.assertEqual(REGISTRY["root"], "profile")
        for rel in REGISTRY["paths"]:
            self.assertTrue((REPO / rel).is_file(), rel)

    def test_settings_wire_both_hooks(self):
        hooks = json.loads((REPO / ".claude" / "settings.json").read_text(encoding="utf-8"))["hooks"]
        pre = hooks["PreToolUse"][0]
        self.assertEqual(pre["matcher"], "Read|Edit|Write")
        for hook, mode in ((pre["hooks"][0], "pretooluse"), (hooks["SessionStart"][0]["hooks"][0], "session-start")):
            # Exec form: no shell parses the launcher, so bash, cmd and PowerShell (which
            # strips double quotes from a raw -Command string) all run the same argv.
            self.assertEqual(set(hook), {"type", "command", "args"})
            # bun, not python: exec form needs a real .exe on Windows, and `python` there
            # can be the Microsoft Store alias, which exits 49 (ui/server/python.ts).
            self.assertEqual(hook["command"], "bun")
            self.assertEqual(hook["args"][0], "-e")
            self.assertEqual(hook["args"][2:], [mode])
            self.assertIn("ui/scripts/profile_overlay.py", hook["args"][1])
            self.assertIn("ui/scripts/pyrun.ts", hook["args"][1])
            # The launcher reads the variable itself; a shell variable would expand to
            # nothing in PowerShell.
            self.assertNotIn("$", hook["args"][1])


class TestLauncher(unittest.TestCase):
    """The hook command from settings.json, run as written, never blocks a tool."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.empty = self.tmp / "empty"
        self.empty.mkdir()
        self.project = self.tmp / "project"
        for rel in [*REGISTRY["paths"], ".gitignore"]:
            (self.project / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(REPO / rel, self.project / rel)
        shutil.copytree(SCRIPT_DIR, self.project / "ui" / "scripts")
        (self.project / "ui" / "server").mkdir()
        shutil.copyfile(REPO / "ui" / "server" / "python.ts", self.project / "ui" / "server" / "python.ts")
        git(self.project, "init", "-q")
        git(self.project, "add", "-A")
        git(self.project, "commit", "-q", "-m", "init")
        self.path = os.pathsep.join([str(Path(sys.executable).parent), os.environ.get("PATH", "")])
        if shutil.which("bun", path=self.path) is None:
            self.skipTest("no `bun` on PATH, which is what the hook command calls")

    def argv(self, event):
        hooks = json.loads((REPO / ".claude" / "settings.json").read_text(encoding="utf-8"))["hooks"]
        hook = hooks[event][0]["hooks"][0]
        return [hook["command"], *hook["args"]]

    def run_command(self, event, project_dir, cwd, stdin):
        env = {**os.environ, "PATH": self.path}
        if project_dir is None:
            env.pop("CLAUDE_PROJECT_DIR", None)
        else:
            env["CLAUDE_PROJECT_DIR"] = str(project_dir)
        return subprocess.run(
            self.argv(event), cwd=cwd, input=stdin,
            capture_output=True, text=True, encoding="utf-8", env=env,
        )

    def read_event(self):
        return json.dumps({"tool_name": "Read", "tool_input": {"file_path": CV}})

    def test_project_dir_without_the_script_lets_the_tool_through(self):
        result = self.run_command("PreToolUse", self.empty, self.empty, self.read_event())
        self.assertEqual((result.returncode, result.stdout.strip()), (0, ""), result.stderr)

    def test_session_start_without_the_script_prints_nothing(self):
        result = self.run_command("SessionStart", self.empty, self.empty, "{}")
        self.assertEqual((result.returncode, result.stdout.strip()), (0, ""), result.stderr)

    def test_project_dir_that_does_not_exist_lets_the_tool_through(self):
        result = self.run_command("PreToolUse", self.tmp / "gone", self.empty, self.read_event())
        self.assertEqual((result.returncode, result.stdout.strip()), (0, ""), result.stderr)

    def test_stale_project_dir_falls_back_to_the_working_folder(self):
        result = self.run_command("PreToolUse", self.empty, self.project, self.read_event())
        self.assertEqual(result.returncode, 0, result.stderr)
        updated = json.loads(result.stdout)["hookSpecificOutput"]["updatedInput"]["file_path"]
        self.assertEqual(Path(updated), (self.project / REGISTRY["root"] / CV).resolve())

    def test_working_subfolder_finds_the_project_above_it(self):
        result = self.run_command("PreToolUse", None, self.project / "ui" / "scripts", self.read_event())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("updatedInput", result.stdout)

    def test_a_first_python_that_exits_49_does_not_stop_the_redirect(self):
        # The Microsoft Store alias comes first on some Windows PATHs, exits 49 and prints nothing.
        stub = self.tmp / "stub"
        entry = self.tmp / "exit49.ts"
        entry.write_text("process.exit(49)", encoding="utf-8")
        for name in ("python.exe", "python3.exe") if sys.platform == "win32" else ("python3", "python"):
            built = subprocess.run(["bun", "build", "--compile", "--outfile", str(stub / name), str(entry)],
                                   capture_output=True, env={**os.environ, "PATH": self.path})
            self.assertEqual(built.returncode, 0, built.stderr)
        self.path = os.pathsep.join([str(stub), self.path])
        result = self.run_command("PreToolUse", self.project, self.empty, self.read_event())
        self.assertEqual(result.returncode, 0, result.stderr)
        updated = json.loads(result.stdout)["hookSpecificOutput"]["updatedInput"]["file_path"]
        self.assertEqual(Path(updated), (self.project / REGISTRY["root"] / CV).resolve())

    def test_project_dir_with_the_script_still_redirects(self):
        result = self.run_command("PreToolUse", self.project, self.empty, self.read_event())
        self.assertEqual(result.returncode, 0, result.stderr)
        updated = json.loads(result.stdout)["hookSpecificOutput"]["updatedInput"]["file_path"]
        self.assertEqual(Path(updated), (self.project / REGISTRY["root"] / CV).resolve())


if __name__ == "__main__":
    unittest.main()
