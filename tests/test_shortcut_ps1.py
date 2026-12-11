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
        capture_output=True, encoding="utf-8", errors="replace", timeout=60)
    assert done.returncode == 0, done.stdout + done.stderr
    return done.stdout.strip()


def test_a_no_removes_this_copys_shortcut_and_leaves_another_copys(tmp_path):
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    link = desktop / "AI Job Search.lnk"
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


def test_a_desktop_path_outside_ascii_is_printed_whole(tmp_path):
    """setup_apply.ts reads this output as UTF-8 and shows it; a user folder name outside ASCII must not turn into "??".
    The name is one Windows' shortcut maker can save under any code page; an Arabic one fails to save on a PC whose
    code page has no Arabic letters, and the output is the same either way."""
    desktop = tmp_path / "Zo\u00eb" / "Desktop"
    desktop.mkdir(parents=True)
    this_copy = ROOT / "ui" / "scripts" / "shortcut.ps1"
    assert shortcut(this_copy, "install", desktop) == f"Desktop shortcut: created ({desktop / 'AI Job Search.lnk'})"
    assert (desktop / "AI Job Search.lnk").exists()


def old_link(desktop: Path, script: Path) -> Path:
    """The "Job Search.lnk" an earlier version put on the desktop, opening the copy that owns `script`."""
    link = desktop / "Job Search.lnk"
    start = script.parent / "start.ps1"
    arguments = f'-NoProfile -ExecutionPolicy Bypass -File "{start}" -PauseOnError'
    maker = ("$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); "
             "$s.TargetPath = $env:PS; $s.Arguments = $env:ARGS; $s.Description = 'Open Job Search'; $s.Save()")
    done = subprocess.run([str(POWERSHELL), "-NoProfile", "-Command", maker], capture_output=True, text=True, timeout=60,
                          env={**os.environ, "LNK": str(link), "PS": str(POWERSHELL), "ARGS": arguments})
    assert done.returncode == 0 and link.exists(), done.stdout + done.stderr
    return link


def test_an_old_job_search_shortcut_of_this_copy_is_replaced_by_the_new_name(tmp_path):
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    this_copy = ROOT / "ui" / "scripts" / "shortcut.ps1"
    old = old_link(desktop, this_copy)

    out = shortcut(this_copy, "install", desktop)
    assert out.startswith("Desktop shortcut: created")
    assert "the old 'Job Search' shortcut of this copy was removed" in out
    assert not old.exists()
    assert (desktop / "AI Job Search.lnk").exists()
    assert sorted(p.name for p in desktop.iterdir()) == ["AI Job Search.lnk"]

    # Nothing old is left, so the next run says nothing about it.
    assert shortcut(this_copy, "install", desktop).startswith("Desktop shortcut: already there")


def test_a_no_also_clears_the_old_shortcut_of_this_copy(tmp_path):
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    this_copy = ROOT / "ui" / "scripts" / "shortcut.ps1"
    old = old_link(desktop, this_copy)

    assert shortcut(this_copy, "remove", desktop).startswith("Desktop shortcut: removed")
    assert not old.exists()


def test_an_old_job_search_shortcut_that_opens_another_copy_is_never_deleted(tmp_path):
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    this_copy = ROOT / "ui" / "scripts" / "shortcut.ps1"
    other_copy = tmp_path / "other" / "ui" / "scripts" / "shortcut.ps1"
    other_copy.parent.mkdir(parents=True)
    shutil.copy(this_copy, other_copy)
    old = old_link(desktop, other_copy)

    out = shortcut(this_copy, "install", desktop)
    assert out.startswith("Desktop shortcut: created") and "the old" not in out
    assert old.exists()
    assert (desktop / "AI Job Search.lnk").exists()

    shortcut(this_copy, "remove", desktop)
    assert old.exists()
