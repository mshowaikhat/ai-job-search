"""install.ps1 end to end, with every program it runs replaced by tests/_install_stub.py.

The script runs in a real Windows PowerShell with a PATH that holds only the stubs and Windows
itself. Only the two functions that read and write the user's PATH in the registry are replaced,
so a test never sees the real tools or changes the real PATH.
"""
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="install.ps1 is Windows only")

ROOT = Path(__file__).resolve().parent.parent
STUB = ROOT / "tests" / "_install_stub.py"
WINDOWS = os.environ.get("SystemRoot", r"C:\Windows")
POWERSHELL = Path(WINDOWS, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
# user-path.txt stands in for the user's PATH in the registry: a new window starts with it.
DRIVER = """
. '{script}' -Path '{repo}'
$saved = Join-Path $env:STUB_STATE 'user-path.txt'
function Update-SessionPath {{ if (Test-Path $saved) {{ $env:Path = "$env:Path;" + ((Get-Content $saved) -join ';') }} }}
function Add-UserPath([string]$dir, [switch]$First) {{
  Add-Content $saved $dir; Update-SessionPath
  if ($First) {{ Add-Content (Join-Path $env:STUB_STATE 'path-first.txt') $dir; $env:Path = "$dir;$env:Path" }}
}}
if ($env:TEST_HEARTBEAT_SECONDS) {{ $HeartbeatSeconds = [double]$env:TEST_HEARTBEAT_SECONDS }}
if ($env:TEST_STEP_TIMEOUT_MINUTES) {{ $StepTimeoutMinutes = [double]$env:TEST_STEP_TIMEOUT_MINUTES }}
# Waits between tries of a failed download, in seconds: short, so a test does not sleep for a minute.
$RetryDelaysSeconds = @(0.05, 0.05, 0.05)
# A test whose python is a real one must not run pip against the network.
if ($env:TEST_NO_PYPDF) {{ function Install-Pypdf {{ param($python) Say 'pypdf' 'left out by this test'; $false }} }}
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
        env = {
            "SystemRoot": WINDOWS, "windir": WINDOWS, "OS": "Windows_NT", "TEMP": str(tmp_path), "TMP": str(tmp_path),
            "PATHEXT": ".COM;.EXE;.BAT;.CMD",
            # Not the Windows folder itself: a py.exe there would find the real Python.
            "PATH": ";".join([str(bin_dir), rf"{WINDOWS}\System32", rf"{WINDOWS}\System32\WindowsPowerShell\v1.0"]),
            "PSModulePath": rf"{WINDOWS}\System32\WindowsPowerShell\v1.0\Modules",
            "SystemDrive": os.environ.get("SystemDrive", "C:"), "ProgramData": str(tmp_path / "ProgramData"),
            "ProgramFiles": str(tmp_path / "Program Files"),
            "USERPROFILE": str(home), "LOCALAPPDATA": str(home / "AppData" / "Local"),
            "APPDATA": str(home / "AppData" / "Roaming"),
            "PORT": str(free_port()),
            "JOB_SEARCH_SERVER_WINDOW": "Hidden",
            "STUB_STATE": str(tmp_path / "state"), "STUB_BIN": str(bin_dir),
            "STUB_BUN_BIN": str(tmp_path / "bunbin"), "STUB_REPO_SOURCE": str(source),
        }

        def has(self, *names, folder=bin_dir):
            folder.mkdir(parents=True, exist_ok=True)
            for name in names:
                stub = folder / f"{name}.cmd"
                stub.write_text(f'@"{sys.executable}" "{STUB}" {name} %*\r\n', encoding="ascii")

        def put_first_on_path(self):
            """The folders install.ps1 put ahead of everything else on the user's PATH."""
            first = tmp_path / "state" / "path-first.txt"
            return first.read_text(encoding="utf-8").splitlines() if first.exists() else []

        def run(self, **extra_env):
            (tmp_path / "state" / "calls.log").write_text("", encoding="utf-8")
            driver = DRIVER.format(script=ROOT / "install.ps1", repo=self.repo)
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


def test_fresh_machine_installs_everything_and_points_at_setup(machine):
    machine.has("winget")
    code, out, calls = machine.run()
    assert code == 0, out
    # Python comes from uv, not from python.org's MSI installer.
    assert winget_ids(calls) == ["Git.Git", "astral-sh.uv", "Oven-sh.Bun"]
    assert ["uv", "python", "install", "3.13", "--default"] in calls
    # uv's VC++ runtime dependency has no per-user installer, so winget would refuse uv without this.
    assert [("--skip-dependencies" in c) for c in calls if c[0] == "winget"] == [False, True, False]
    assert machine.put_first_on_path() == [str(machine.root / "uvbin")]
    assert all("--scope" in c and c[c.index("--scope") + 1] == "user" for c in calls if c[0] == "winget")
    assert ["bun", "add", "-g", "agent-browser", "--ignore-scripts", "--minimum-release-age=604800"] in calls
    assert ["agent-browser", "install"] in calls
    assert ["git", "clone", "https://github.com/mshowaikhat/ai-job-search.git", str(machine.repo)] in calls
    assert ["bun", "install", "--frozen-lockfile", "--ignore-scripts"] in calls
    # Built, not started: the app has nothing to show before /setup, which offers the shortcut and opens it.
    assert not list(machine.root.rglob("*.lnk"))
    assert not (machine.root / "state" / "server-window.txt").exists()
    assert "App: running" not in out
    assert "  2. Type /setup and press Enter." in out.splitlines()
    # No AI agent on this machine: the closing lines say so and where to get one, not to open one that is not there.
    assert "None was found on this computer." in out
    assert "  1. Install Claude Code (https://claude.com/claude-code) or OpenCode (https://opencode.ai)" in out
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
                 "Repo: already at", "Privacy hook: already installed", "App: up to date"):
        assert line in out
    assert "Nothing changed: everything was already set up." in out


def test_tools_already_present_skips_winget(machine):
    machine.has("git", "python", "bun", "agent-browser")
    code, out, calls = machine.run()
    assert code == 0, out
    assert winget_ids(calls) == []
    assert ["bun", "add", "-g", "agent-browser", "--ignore-scripts", "--minimum-release-age=604800"] not in calls
    assert "Git: already installed" in out


def test_the_closing_lines_name_the_ai_agent_that_is_installed(machine):
    machine.has("git", "python", "bun", "agent-browser", "opencode")
    code, out, _ = machine.run()
    assert code == 0, out
    assert f"  1. Open OpenCode in this folder: {machine.repo}" in out.splitlines()
    assert "None was found" not in out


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


def real_exe(folder: Path, name: str) -> Path:
    """A real <name>.exe in folder that runs the Python running these tests (a venv launcher)."""
    nt = Path(sys.base_prefix, "Lib", "venv", "scripts", "nt")
    launcher = next(f for f in (nt / "venvlauncher.exe", nt / "python.exe") if f.exists())
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy(launcher, folder / f"{name}.exe")
    (folder / "pyvenv.cfg").write_text(f"home = {sys.base_prefix}\n", encoding="utf-8")
    return folder / f"{name}.exe"


@pytest.mark.parametrize("base, folder", [
    ("LOCALAPPDATA", r"Programs\Python\Python312"),
    ("ProgramFiles", "Python313"),
    ("USERPROFILE", "miniconda3"),
    ("USERPROFILE", "anaconda3"),
    ("USERPROFILE", "miniforge3"),
    ("LOCALAPPDATA", "miniconda3"),
    ("ProgramData", "miniconda3"),
    ("ProgramData", "anaconda3"),
])
def test_python_in_a_usual_folder_is_used_and_put_first_on_path(machine, base, folder):
    machine.has("winget", "git", "bun", "agent-browser")
    home = Path(machine.env[base], folder)
    real_exe(home, "python")
    code, out, calls = machine.run(TEST_NO_PYPDF="1")
    assert code == 0, out
    assert winget_ids(calls) == []
    assert f"Python: already installed, added {home} to PATH" in out
    assert machine.put_first_on_path() == [str(home)]


def test_python_of_the_active_conda_env_is_used(machine):
    machine.has("winget", "git", "bun", "agent-browser")
    env = machine.root / "conda" / "envs" / "work"
    real_exe(env, "python")
    code, out, calls = machine.run(CONDA_PREFIX=str(env), TEST_NO_PYPDF="1")
    assert code == 0, out
    assert winget_ids(calls) == []
    assert machine.put_first_on_path() == [str(env)]


@pytest.mark.parametrize("launcher", ["py", "python3"])
def test_python_found_by_a_launcher_is_used_by_its_real_path(machine, launcher):
    machine.has("winget", "git", "bun", "agent-browser", launcher)
    home = machine.root / "pyhome"
    machine.has("python", folder=home)
    code, out, calls = machine.run(STUB_PYTHON_TARGET=str(home / "python.cmd"))
    assert code == 0, out
    assert winget_ids(calls) == []
    assert f"Python: already installed, added {home} to PATH" in out


def test_store_python_alias_is_skipped_and_the_real_one_goes_ahead_of_it(machine):
    store = machine.root / "WindowsApps"
    machine.has("python", folder=store)
    machine.env["PATH"] = f"{store};{machine.env['PATH']}"
    machine.has("winget", "git", "bun", "agent-browser")
    code, out, calls = machine.run()
    assert code == 0, out
    assert winget_ids(calls) == ["astral-sh.uv"]
    assert machine.put_first_on_path() == [str(machine.root / "uvbin")]


def test_python_comes_from_an_installed_uv_without_winget_for_it(machine):
    machine.has("winget", "git", "bun", "agent-browser", "uv")
    code, out, calls = machine.run()
    assert code == 0, out
    assert winget_ids(calls) == []
    assert ["uv", "python", "install", "3.13", "--default"] in calls
    assert "Python: installing... done" in out.splitlines()


def test_uv_failing_to_get_python_stops_with_a_next_step(machine):
    machine.has("winget", "git", "bun", "agent-browser")
    code, out, _ = machine.run(STUB_UV_FAIL="1")
    assert code == 1
    assert ("Stopped: uv could not install Python (error: Failed to download "
            "https://github.com/astral-sh/python-build-standalone/releases). Check your internet connection") in out
    assert not any(marker in out for marker in TRACE_MARKERS), out


def test_git_in_program_files_is_used_and_put_on_path(machine):
    machine.has("winget", "python", "bun", "agent-browser")
    cmd = Path(machine.env["ProgramFiles"], "Git", "cmd")
    real_exe(cmd, "git")
    code, out, calls = machine.run()
    assert winget_ids(calls) == []
    assert f"Git: already installed, added {cmd} to PATH" in out
    # The stand-in git.exe is Python, so the clone fails, which shows this git is the one used.
    assert code == 1 and "Stopped: git could not clone" in out


def test_bun_in_its_own_folder_is_used_and_put_on_path(machine):
    machine.has("winget", "git", "python", "agent-browser")
    bun = Path(machine.env["USERPROFILE"], ".bun", "bin")
    real_exe(bun, "bun")
    _, out, calls = machine.run()
    assert winget_ids(calls) == []
    assert f"Bun: already installed, added {bun} to PATH" in out
    assert machine.put_first_on_path() == [str(bun)]


def test_a_slow_install_says_it_is_still_working(machine):
    machine.has("winget")
    code, out, _ = machine.run(STUB_WINGET_SECONDS="2.5", TEST_HEARTBEAT_SECONDS="1")
    assert code == 0, out
    lines = out.splitlines()
    assert lines[:3] == ["Git: installing... ", "Git: still installing, 0 min 01 s so far",
                         "Git: still installing, 0 min 02 s so far"], out
    assert "Git: done" in lines


def test_a_stuck_install_is_stopped_with_a_next_step(machine):
    machine.has("winget")
    started = time.monotonic()
    code, out, _ = machine.run(STUB_WINGET_SECONDS="60", TEST_STEP_TIMEOUT_MINUTES="0.05")
    assert time.monotonic() - started < 40
    assert code == 1
    assert ("Stopped: Git was still installing after 0.05 minutes, so this script stopped it. "
            "Restart the PC, then run this script again. If it stops here again, install Git from "
            "https://git-scm.com/download/win.") in out
    assert not any(marker in out for marker in TRACE_MARKERS), out
    assert not (machine.root / "bin" / "git.cmd").exists()


def test_a_working_python_shim_on_path_is_left_first(machine):
    machine.has("winget", "git", "bun", "agent-browser", "python")
    real = machine.root / "pyenv" / "versions" / "3.12"
    machine.has("python", folder=real)
    code, out, calls = machine.run(STUB_SHIM_TARGET=str(real / "python.cmd"))
    assert code == 0, out
    assert winget_ids(calls) == []
    assert "Python: already installed" in out.splitlines()
    assert machine.put_first_on_path() == []


def test_the_launcher_starts_the_server_with_no_console_and_opens_it_in_the_saved_language(machine):
    machine.has("winget")
    assert machine.run()[0] == 0
    (machine.repo / "profile").mkdir()
    (machine.repo / "profile" / "setup.json").write_text('{"version": 1, "answered": [], "language": "ar"}', encoding="utf-8")
    launcher = machine.repo / "ui" / "scripts" / "start.ps1"
    done = subprocess.run([str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(launcher), "-NoBrowser"],
                          env=machine.env, cwd=machine.root, capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stdout + done.stderr
    assert f"App: running at http://localhost:{machine.env['PORT']}/?lang=ar" in done.stdout
    assert (machine.root / "state" / "server-window.txt").read_text(encoding="utf-8") in ("hidden", "none")


def test_the_launcher_opens_its_own_running_app_and_refuses_another_copys(machine):
    """Two copies share the default port. Opening the other copy would show its jobs and settings as this one's."""
    machine.has("winget")
    assert machine.run()[0] == 0
    answer = {}

    class Health(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps(answer).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", int(machine.env["PORT"])), Health)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    launcher = machine.repo / "ui" / "scripts" / "start.ps1"

    def launch():
        return subprocess.run([str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(launcher), "-NoBrowser"],
                              env=machine.env, cwd=machine.root, capture_output=True, text=True, timeout=120)
    try:
        answer.update(ok=True, copy=str(machine.repo))
        mine = launch()
        assert mine.returncode == 0, mine.stdout + mine.stderr
        assert "App: already running" in mine.stdout

        answer.update(copy=str(machine.root / "another-copy"))
        other = launch()
        assert other.returncode == 1
        assert f"Stopped: Another copy of AI Job Search is already running from {machine.root / 'another-copy'}." in other.stdout

        # A copy from before health named its folder.
        del answer["copy"]
        old = launch()
        assert old.returncode == 1
        assert "Stopped: Another copy of AI Job Search is already running. Close its window" in old.stdout
    finally:
        server.shutdown()


def browser_downloads(calls):
    return [c for c in calls if c == ["agent-browser", "install"]]


def test_a_dropped_browser_download_is_tried_again_and_the_install_goes_on(machine):
    machine.has("winget", "git", "python", "bun", "agent-browser")
    code, out, calls = machine.run(STUB_BROWSER_FAILS="2")
    assert code == 0, out
    assert len(browser_downloads(calls)) == 3
    assert out.count("Browser for agent-browser: failed (") == 2
    assert "os error 10054). Trying again in 0.05 s, try 2 of 4." in out
    assert "Browser for agent-browser: downloading... done" in out.splitlines()


def test_a_browser_download_that_keeps_failing_stops_after_four_tries_with_a_next_step(machine):
    machine.has("winget", "git", "python", "bun", "agent-browser")
    code, out, calls = machine.run(STUB_BROWSER_FAILS="9")
    assert code == 1
    assert len(browser_downloads(calls)) == 4
    assert "Stopped: agent-browser could not download its browser after 4 tries" in out
    assert "Check your internet connection, then run this script again." in out
    assert not any(marker in out for marker in TRACE_MARKERS), out


def pip_calls(calls):
    return [c for c in calls if c[:3] == ["python", "-m", "pip"]]


def test_pypdf_is_installed_once_for_the_python_the_app_runs(machine):
    machine.has("winget", "git", "python", "bun", "agent-browser")
    code, out, calls = machine.run()
    assert code == 0, out
    assert pip_calls(calls) == [["python", "-m", "pip", "install", "--disable-pip-version-check", "--quiet", "pypdf"]]
    assert "pypdf: installing... done" in out.splitlines()
    # The second run finds it and installs nothing.
    code, out, calls = machine.run()
    assert code == 0, out
    assert pip_calls(calls) == []
    assert "pypdf: already installed" in out.splitlines()
    assert "Nothing changed: everything was already set up." in out


def test_a_python_marked_externally_managed_gets_pypdf_with_the_flag_that_allows_it(machine):
    machine.has("winget", "git", "python", "bun", "agent-browser")
    code, out, calls = machine.run(STUB_PIP_MANAGED="1")
    assert code == 0, out
    assert [("--break-system-packages" in c) for c in pip_calls(calls)] == [False, True]
    assert "pypdf: installing... done" in out.splitlines()


def test_pypdf_failing_is_said_plainly_and_does_not_stop_the_install(machine):
    machine.has("winget", "git", "python", "bun", "agent-browser")
    code, out, calls = machine.run(STUB_PIP_FAILS="9")
    assert code == 0, out
    assert len(pip_calls(calls)) == 4
    assert "not installed (ERROR: Could not connect to pypi.org). /apply checks a CV's text with pdftotext" in out
    assert "python -m pip install pypdf" in out
    assert "  2. Type /setup and press Enter." in out.splitlines()


def test_missing_latex_is_named_with_what_to_install_before_the_next_steps(machine):
    machine.has("winget", "git", "python", "bun", "agent-browser")
    code, out, _ = machine.run()
    assert code == 0, out
    lines = out.splitlines()
    assert "LaTeX: not found (missing: lualatex, xelatex)" in lines
    assert any("/apply needs lualatex (for the CV) and xelatex (for the cover letter) to make PDFs" in l for l in lines)
    assert any("install TinyTeX (https://yihui.org/tinytex/) or Basic MiKTeX (https://miktex.org/download)" in l for l in lines)
    assert lines.index("LaTeX: not found (missing: lualatex, xelatex)") < lines.index("  2. Type /setup and press Enter.")


def test_latex_in_a_usual_folder_counts_as_found_and_one_missing_engine_is_named(machine):
    machine.has("winget", "git", "python", "bun", "agent-browser")
    tiny = Path(machine.env["APPDATA"], "TinyTeX", "bin", "windows")
    tiny.mkdir(parents=True)
    (tiny / "lualatex.exe").touch()
    _, out, _ = machine.run()
    assert "LaTeX: not found (missing: xelatex)" in out.splitlines()
    (tiny / "xelatex.exe").touch()
    _, out, _ = machine.run()
    assert "LaTeX: found (lualatex and xelatex)" in out.splitlines()
