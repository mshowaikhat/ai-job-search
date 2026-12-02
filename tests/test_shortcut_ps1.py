"""shortcut.ps1 against a scratch desktop folder: what a yes and a no to setup's shortcut question leave there."""
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="shortcut.ps1 is Windows only")

ROOT = Path(__file__).resolve().parent.parent
POWERSHELL = Path(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")


def shortcut(script: Path, action: str, desktop: Path) -> str:
    done = subprocess.run(
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script), action, "-Folder", str(desktop)],
        capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stdout + done.stderr
    return done.stdout.strip()


def test_a_no_removes_this_copys_shortcut_and_leaves_another_copys(tmp_path):
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    link = desktop / "Job Search.lnk"
    this_copy = ROOT / "ui" / "scripts" / "shortcut.ps1"
    other_copy = tmp_path / "other" / "ui" / "scripts" / "shortcut.ps1"
    other_copy.parent.mkdir(parents=True)
    shutil.copy(this_copy, other_copy)

    assert shortcut(this_copy, "remove", desktop) == "Desktop shortcut: none to remove"

    assert shortcut(this_copy, "install", desktop).startswith("Desktop shortcut: created")
    assert shortcut(this_copy, "install", desktop).startswith("Desktop shortcut: already there")
    assert shortcut(this_copy, "remove", desktop).startswith("Desktop shortcut: removed")
    assert not link.exists()

    shortcut(other_copy, "install", desktop)
    assert shortcut(this_copy, "remove", desktop).startswith("Desktop shortcut: left as it is, it opens another copy")
    assert link.exists()
