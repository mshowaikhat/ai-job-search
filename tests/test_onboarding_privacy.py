"""Guards for the onboarding privacy warnings (issue #345).

/setup writes personal data, and the warning about where it may go must sit
at the point of decision: next to the commands that get the repo, not in a
section about updates downstream of them. A real user hit exactly this in
the original project. In this edition install.ps1 clones the repo and
/setup keeps the profile under profile/, so the README and SETUP.md say
where the data goes, that a fork is public, and point at SETUP.md section 8,
and /setup checks the origin's visibility BEFORE writing anything, not in
its closing notes.
"""
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
README = REPO / "README.md"
SETUP_GUIDE = REPO / "SETUP.md"
SETUP_COMMAND = REPO / ".claude" / "commands" / "setup.md"


def section(text: str, heading: str) -> str:
    """Body of a markdown section up to the next heading of the same level."""
    level = heading.split(" ")[0]
    pattern = re.compile(
        rf"^{re.escape(heading)}\n(.*?)(?=^{level} |\Z)", re.MULTILINE | re.DOTALL
    )
    match = pattern.search(text)
    return match.group(1) if match else ""


class TestPrivacyWarningsAtTheDecisionPoint(unittest.TestCase):
    def test_readme_install_section_says_where_the_profile_goes(self):
        body = section(README.read_text(encoding="utf-8"), "## Install and set up")
        self.assertIn("install.ps1", body, "sanity: the install command lives in this section")
        self.assertIn("profile/", body, "the README must say /setup writes the profile under profile/")
        self.assertRegex(body, re.compile(r"\bfork\b.*\bpublic\b", re.IGNORECASE | re.DOTALL),
                         "the README must say a fork would be public")
        self.assertRegex(body, re.compile(r"section 8|#8-", re.IGNORECASE),
                         "the README must point at SETUP.md section 8")

    def test_setup_guide_warns_next_to_the_clone_command(self):
        body = section(SETUP_GUIDE.read_text(encoding="utf-8"), "## 2. Get the repo")
        self.assertIn("git clone", body, "sanity: the clone command lives in this section")
        self.assertRegex(body, re.compile(r"public", re.IGNORECASE), "SETUP.md must say a fork is public")
        self.assertIn("personal data", body, "SETUP.md must say /setup writes personal data")
        self.assertRegex(body, re.compile(r"section 8|#8-", re.IGNORECASE), "SETUP.md must point at section 8")

    def test_setup_guide_section_8_exists_where_setup_command_sends_users(self):
        self.assertIn("## 8. Updates, and keeping your data private", SETUP_GUIDE.read_text(encoding="utf-8"))
        self.assertIn("SETUP.md section 8", SETUP_COMMAND.read_text(encoding="utf-8"))


class TestSetupChecksOriginBeforeWriting(unittest.TestCase):
    def test_preflight_exists_and_precedes_profile_generation(self):
        text = SETUP_COMMAND.read_text(encoding="utf-8")
        self.assertIn(
            "git remote get-url origin",
            text,
            "/setup must check where the working copy would publish to",
        )
        preflight_at = text.index("git remote get-url origin")
        writes_at = text.index("## Step 3: Generate Profile Files")
        self.assertLess(
            preflight_at,
            writes_at,
            "the origin check must run before any profile file is written - the "
            "existing Step 4 note fires after everything is already on disk",
        )
        self.assertIn(
            "public",
            text[max(0, preflight_at - 2000) : preflight_at + 2000].lower(),
            "the preflight must be about public visibility, not just remote presence",
        )


if __name__ == "__main__":
    unittest.main()
