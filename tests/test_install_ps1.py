"""install.ps1 end to end, with every program it runs replaced by tests/_install_stub.py.

The script runs in a real Windows PowerShell with a PATH that holds only the stubs and Windows
itself. Only the two functions that read and write the user's PATH in the registry are replaced,
so a test never sees the real tools or changes the real PATH.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="install.ps1 is Windows only")

ROOT = Path(__file__).resolve().parent.parent
STUB = ROOT / "tests" / "_install_stub.py"
WINDOWS = os.environ.get("SystemRoot", r"C:\Windows")
POWERSHELL = Path(WINDOWS, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
# user-path.txt stands in for the user's PATH in the registry: a new window starts with it.
DRIVER = """
. '{script}' -Path '{repo}' -ShortcutFolder '{desktop}' -NoBrowser
$saved = Join-Path $env:STUB_STATE 'user-path.txt'
function Update-SessionPath {{ if (Test-Path $saved) {{ $env:Path = "$env:Path;" + ((Get-Content $saved) -join ';') }} }}
function Add-UserPath([string]$dir) {{ Add-Content $saved $dir; Update-SessionPath }}
Update-SessionPath
Invoke-Install
"""
TRACE_MARKERS = ("CategoryInfo", "FullyQualifiedErrorId", "At line:", "+ ~")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def machine(tmp_path):
    """A fake machine: a bin folder of stubs, a home folder and a repo for `git clone` to copy."""
    bin_dir, home = tmp_path / "bin", tmp_path / "home"
    for folder in (bin_dir, home, tmp_path / "state"):
        folder.mkdir()
    source = tmp_path / "source"
    (source / ".git").mkdir(parents=True)
    (source / "ui" / "scripts").mkdir(parents=True)
    (source / "ui" / "package.json").write_text("{}", encoding="utf-8")
    (source / "ui" / "scripts" / "privacy.py").write_text("", encoding="utf-8")
    shutil.copy(ROOT / "ui" / "scripts" / "start.ps1", source / "ui" / "scripts" / "start.ps1")

    class Machine:
        root = tmp_path
        repo = home / "ai-job-search"
        desktop = tmp_path / "desktop"
        env = {
            "SystemRoot": WINDOWS, "windir": WINDOWS, "OS": "Windows_NT", "TEMP": str(tmp_path), "TMP": str(tmp_path),
            "PATHEXT": ".COM;.EXE;.BAT;.CMD",
            "PATH": ";".join([str(bin_dir), rf"{WINDOWS}\System32", rf"{WINDOWS}\System32\WindowsPowerShell\v1.0", WINDOWS]),
            "PSModulePath": rf"{WINDOWS}\System32\WindowsPowerShell\v1.0\Modules",
            "SystemDrive": os.environ.get("SystemDrive", "C:"), "ProgramData": str(tmp_path / "ProgramData"),
            "USERPROFILE": str(home), "LOCALAPPDATA": str(home / "AppData" / "Local"),
            "APPDATA": str(home / "AppData" / "Roaming"),
            "PORT": str(free_port()),
            "STUB_STATE": str(tmp_path / "state"), "STUB_BIN": str(bin_dir),
            "STUB_BUN_BIN": str(tmp_path / "bunbin"), "STUB_REPO_SOURCE": str(source),
        }

        def has(self, *names):
            for name in names:
                stub = bin_dir / f"{name}.cmd"
                stub.write_text(f'@"{sys.executable}" "{STUB}" {name} %*\r\n', encoding="ascii")

        def run(self, **extra_env):
            (tmp_path / "state" / "calls.log").write_text("", encoding="utf-8")
            self.desktop.mkdir(exist_ok=True)
            driver = DRIVER.format(script=ROOT / "install.ps1", repo=self.repo, desktop=self.desktop)
            done = subprocess.run(
                [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", driver],
                env={**self.env, **extra_env}, cwd=tmp_path, capture_output=True, text=True, timeout=120)
            lines = (tmp_path / "state" / "calls.log").read_text(encoding="utf-8").splitlines()
            return done.returncode, done.stdout + done.stderr, [json.loads(line) for line in lines]

    return Machine()


def winget_ids(calls):
    return [c[c.index("--id") + 1] for c in calls if c[0] == "winget"]


def installs(calls):
    """The calls that change something, as opposed to look something up."""
    return [c for c in calls if c[0] == "winget" or c[1:2] in (["clone"], ["add"], ["install"], ["run"])]


def test_fresh_machine_installs_everything_and_opens_the_app(machine):
    machine.has("winget")
    code, out, calls = machine.run()
    assert code == 0, out
    assert winget_ids(calls) == ["Git.Git", "Python.Python.3.13", "Oven-sh.Bun"]
    assert all("--scope" in c and c[c.index("--scope") + 1] == "user" for c in calls if c[0] == "winget")
    assert ["bun", "add", "-g", "agent-browser", "--ignore-scripts", "--minimum-release-age=604800"] in calls
    assert ["agent-browser", "install"] in calls
    assert ["git", "clone", "https://github.com/mshowaikhat/ai-job-search.git", str(machine.repo)] in calls
    assert ["bun", "install", "--frozen-lockfile", "--ignore-scripts"] in calls
    assert (machine.desktop / "Job Search.lnk").exists()
    assert f"App: running at http://localhost:{machine.env['PORT']}" in out
    for line in ("Git: installing... done", "agent-browser: installing... done", "App: building, about a minute... done"):
        assert line in out.splitlines()
    assert "Nothing changed" not in out


def test_second_run_changes_nothing_and_says_so(machine):
    machine.has("winget")
    assert machine.run()[0] == 0
    code, out, calls = machine.run()
    assert code == 0, out
    assert installs(calls) == []
    for line in ("Git: already installed", "Python: already installed", "Bun: already installed",
                 "agent-browser: already installed", "Browser for agent-browser: already downloaded",
                 "Repo: already at", "Privacy hook: already installed", "Desktop shortcut: already there",
                 "App: up to date"):
        assert line in out
    assert "Nothing changed: everything was already set up." in out


def test_tools_already_present_skips_winget(machine):
    machine.has("git", "python", "bun", "agent-browser")
    code, out, calls = machine.run()
    assert code == 0, out
    assert winget_ids(calls) == []
    assert ["bun", "add", "-g", "agent-browser", "--ignore-scripts", "--minimum-release-age=604800"] not in calls
    assert "Git: already installed" in out


def test_winget_failure_stops_with_a_next_step_and_no_trace(machine):
    machine.has("winget")
    code, out, calls = machine.run(STUB_WINGET_FAIL="1")
    assert code == 1
    assert winget_ids(calls) == ["Git.Git"]
    assert "Stopped: winget could not install Git (Installer hash does not match" in out
    assert "Install it from https://git-scm.com/download/win, then run this script again." in out
    assert not any(marker in out for marker in TRACE_MARKERS), out
    assert not machine.repo.exists()


def test_missing_winget_says_where_to_get_it(machine):
    code, out, _ = machine.run()
    assert code == 1
    assert "Install 'App Installer' from the Microsoft Store" in out
    assert not any(marker in out for marker in TRACE_MARKERS), out


def test_a_foreign_folder_at_the_target_is_left_alone(machine):
    machine.has("git", "python", "bun", "agent-browser")
    machine.repo.mkdir(parents=True)
    (machine.repo / "notes.txt").write_text("mine", encoding="utf-8")
    code, out, calls = machine.run()
    assert code == 1
    assert "already exists and is not this app's folder" in out
    assert not [c for c in calls if c[1:2] == ["clone"]]
    assert (machine.repo / "notes.txt").read_text(encoding="utf-8") == "mine"
