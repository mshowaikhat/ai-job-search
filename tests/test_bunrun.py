"""ui/scripts/bunrun.cmd: runs Bun from the ui folder and finds it the way install.ps1's Find-Bun does.

/setup runs every command through it, because an agent session opened before install.ps1 ran has no Bun on PATH,
and because the agent may be in PowerShell or in Git Bash. The wrapper runs against a fake Bun (a venv launcher of the
Python running these tests, which accepts -c) in each folder Find-Bun looks in, with a PATH that holds only Windows.
"""
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="bunrun.cmd is Windows only")

ROOT = Path(__file__).resolve().parent.parent
WRAPPER = ROOT / "ui" / "scripts" / "bunrun.cmd"
UI = ROOT / "ui"
WINDOWS = os.environ.get("SystemRoot", r"C:\Windows")


def fake_bun(folder: Path) -> Path:
    nt = Path(sys.base_prefix, "Lib", "venv", "scripts", "nt")
    launcher = next(f for f in (nt / "venvlauncher.exe", nt / "python.exe") if f.exists())
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy(launcher, folder / "bun.exe")
    (folder / "pyvenv.cfg").write_text(f"home = {sys.base_prefix}\n", encoding="utf-8")
    return folder / "bun.exe"


@pytest.fixture
def home(tmp_path):
    class Home:
        root = tmp_path
        env = {
            "SystemRoot": WINDOWS, "windir": WINDOWS, "ComSpec": rf"{WINDOWS}\System32\cmd.exe", "PATHEXT": ".COM;.EXE;.BAT;.CMD",
            "PATH": rf"{WINDOWS}\System32", "TEMP": str(tmp_path), "TMP": str(tmp_path),
            "USERPROFILE": str(tmp_path / "user"), "LOCALAPPDATA": str(tmp_path / "local"),
        }

        def run(self, *args, cwd=None, **env):
            return subprocess.run([str(WRAPPER), *args], env={**self.env, **env}, cwd=cwd or tmp_path,
                                  capture_output=True, text=True, timeout=60)

    return Home()


CWD = ("-c", "import os; print(os.getcwd())")


@pytest.mark.parametrize("where", ["bun folder", "winget links", "winget packages", "on path"])
def test_bun_is_found_in_every_folder_find_bun_looks_in_and_runs_from_the_ui_folder(home, where):
    user, local = home.root / "user", home.root / "local"
    path = home.env["PATH"]
    if where == "bun folder":
        fake_bun(user / ".bun" / "bin")
    elif where == "winget links":
        fake_bun(local / "Microsoft" / "WinGet" / "Links")
    elif where == "winget packages":
        fake_bun(local / "Microsoft" / "WinGet" / "Packages" / "Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe" / "bun-windows-x64")
    else:
        fake_bun(home.root / "bin")
        path = f"{home.root / 'bin'};{path}"
    # Run from a folder that is neither the repo nor ui, as an agent's shell is after it resets.
    done = home.run(*CWD, cwd=home.root, PATH=path)
    assert done.returncode == 0, done.stdout + done.stderr
    assert Path(done.stdout.strip()).resolve() == UI.resolve()


def test_the_exit_code_and_every_argument_reach_bun_unchanged(home):
    fake_bun(home.root / "user" / ".bun" / "bin")
    done = home.run("-c", "import sys; print(sys.argv[1:]); sys.exit(3)", "Data Analyst, BI", "--json")
    assert done.returncode == 3
    assert "Data Analyst, BI" in done.stdout and "--json" in done.stdout


def test_without_bun_it_says_what_to_do_and_fails_with_a_code_the_caller_can_read(home):
    done = home.run("--version")
    assert done.returncode == 9
    assert "Bun was not found on this computer. Run install.ps1 again" in done.stderr


def test_the_wrapper_looks_in_the_folders_find_bun_looks_in():
    ps1 = (ROOT / "install.ps1").read_text(encoding="utf-8")
    find_bun = re.search(r"function Find-Bun \{(.*?)\n\}", ps1, re.S).group(1)
    places = re.findall(r"\$env:(\w+), '([^']+)'", find_bun)
    assert len(places) == 3, find_bun
    cmd = WRAPPER.read_text(encoding="utf-8")
    for base, rest in places:
        if "*" in rest:
            # A glob in both: the wrapper loops over the package folders, then names the file inside.
            folder, _, exe = rest.partition("\\bun-windows-x64\\")
            assert f"%{base}%\\{folder}" in cmd and f"bun-windows-x64\\{exe}" in cmd, rest
        else:
            assert f"%{base}%\\{rest}" in cmd, (base, rest)
