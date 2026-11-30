"""Guards for /apply's first-use LaTeX install.

/apply installs TinyTeX when lualatex is missing, before Step 5 compiles
anything. The step must come before the compile, fetch the installer from
TinyTeX's own site, never rerun the installer over an existing TinyTeX (it
deletes the folder first), and install the same template packages SETUP.md
lists, so the two cannot drift apart.
"""
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
APPLY = (REPO / ".claude" / "commands" / "apply.md").read_text(encoding="utf-8")
SETUP_GUIDE = (REPO / "SETUP.md").read_text(encoding="utf-8")


def packages(text: str) -> set[str]:
    """Package names of the first `tlmgr install` command, across line continuations."""
    match = re.search(r"tlmgr install ((?:\\\n|[^\n])+)", text)
    assert match, "no tlmgr install command"
    return set(match.group(1).replace("\\\n", " ").split())


class ApplyInstallsLatexOnFirstUse(unittest.TestCase):
    def setUp(self):
        start = APPLY.index("### LaTeX on first use")
        self.step = APPLY[start : APPLY.index("### 5a. Compile")]

    def test_step_runs_before_the_compile(self):
        self.assertLess(APPLY.index("### LaTeX on first use"), APPLY.index("### 5a. Compile"))

    def test_installer_comes_from_tinytex_itself(self):
        self.assertIn("https://tinytex.yihui.org/install-bin-windows.bat", self.step)

    def test_existing_tinytex_is_reused_not_reinstalled(self):
        reuse = self.step.index("look for an existing TinyTeX")
        install = self.step.index("install-bin-windows.bat")
        self.assertLess(reuse, install)
        self.assertIn("Never run the installer over an existing TinyTeX", self.step)

    def test_template_packages_match_setup_guide(self):
        self.assertEqual(packages(self.step), packages(SETUP_GUIDE))


if __name__ == "__main__":
    unittest.main()
