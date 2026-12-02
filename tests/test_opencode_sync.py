import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPT = REPO_ROOT / "tools" / "opencode_sync.py"


def run(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(SCRIPT), "--root", str(root), *args], capture_output=True, text=True)


class RepoInSync(unittest.TestCase):
    def test_every_command_and_agent_has_an_opencode_counterpart(self):
        result = run(REPO_ROOT, "--check")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rank_maps_to_the_command_file_and_scorer_is_a_read_only_subagent(self):
        config = json.loads((REPO_ROOT / "opencode.json").read_text(encoding="utf-8"))
        self.assertEqual(config["command"]["rank"]["template"], "{file:.claude/commands/rank.md}")
        self.assertIn("CLAUDE.md", config["instructions"])
        scorer = (REPO_ROOT / ".opencode" / "agents" / "posting-scorer.md").read_text(encoding="utf-8")
        self.assertIn("mode: subagent", scorer)
        self.assertIn("  edit: deny", scorer)
        self.assertIn('    "*": deny', scorer)
        self.assertIn('    "python3 tools/posting_guard.py*": allow', scorer)


class Fixture(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        claude = self.root / ".claude"
        (claude / "commands").mkdir(parents=True)
        (claude / "agents").mkdir()
        (claude / "settings.json").write_text(
            json.dumps({"permissions": {"allow": ["Bash(python tools/fetch_page.py:*)", "Skill(x)"]}}), encoding="utf-8"
        )
        (claude / "commands" / "rank.md").write_text("# /rank - Triage jobs\n\nBody\n", encoding="utf-8")
        (claude / "agents" / "scorer.md").write_text(
            "---\nname: scorer\ndescription: Scores jobs\ntools: Read, Bash\n---\n\nPrompt\n", encoding="utf-8"
        )
        self.assertEqual(run(self.root).returncode, 0)

    def test_generated_fixture_passes_check(self):
        self.assertEqual(run(self.root, "--check").returncode, 0)

    def test_new_command_without_regeneration_fails(self):
        (self.root / ".claude" / "commands" / "scrape.md").write_text("# /scrape - Find jobs\n", encoding="utf-8")
        result = run(self.root, "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn("opencode.json", result.stderr)

    def test_new_agent_without_regeneration_fails(self):
        (self.root / ".claude" / "agents" / "fetcher.md").write_text(
            "---\nname: fetcher\ndescription: Fetches\ntools: Read\n---\n\nPrompt\n", encoding="utf-8"
        )
        result = run(self.root, "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn(".opencode/agents/fetcher.md", result.stderr)

    def test_removed_agent_leaves_an_orphan_that_fails(self):
        (self.root / ".claude" / "agents" / "scorer.md").unlink()
        result = run(self.root, "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn(".opencode/agents/scorer.md has no source", result.stderr)

    def test_tools_list_maps_to_permissions(self):
        text = (self.root / ".opencode" / "agents" / "scorer.md").read_text(encoding="utf-8")
        self.assertIn("  read: allow", text)
        self.assertIn("  webfetch: deny", text)
        self.assertIn('    "python tools/fetch_page.py*": allow', text)
        self.assertTrue(text.endswith("\nPrompt\n"))


class CommittedSettingsDecide(Fixture):
    """A private working settings.json (skip-worktree in the owner's checkout) must not change the output."""

    def git(self, *args: str) -> None:
        subprocess.run(
            ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", *args],
            cwd=self.root, check=True, capture_output=True,
        )

    def test_working_settings_that_differ_from_head_do_not_fail_check(self):
        self.git("init", "-q")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "fixture")
        (self.root / ".claude" / "settings.json").write_text(
            json.dumps({"permissions": {"allow": ["Bash(private-tool:*)"]}}), encoding="utf-8"
        )
        self.assertEqual(run(self.root, "--check").returncode, 0)
        self.assertEqual(run(self.root).returncode, 0)
        agent = (self.root / ".opencode" / "agents" / "scorer.md").read_text(encoding="utf-8")
        self.assertNotIn("private-tool", agent)
        self.assertIn("python tools/fetch_page.py*", agent)


if __name__ == "__main__":
    unittest.main()
