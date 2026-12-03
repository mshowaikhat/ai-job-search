"""Stand-in for every program install.ps1 runs, so its tests touch no real machine state.

Each stubbed program is a <name>.cmd in the test's bin folder that calls this file with its own
name first. Calls are appended to calls.log in STUB_STATE. A program counts as installed when its
.cmd exists, so the winget stub "installs" one by writing its .cmd.
"""
import http.server
import json
import os
import shutil
import sys
import time
from pathlib import Path

STATE = Path(os.environ["STUB_STATE"])
BIN = Path(os.environ["STUB_BIN"])
BUN_BIN = Path(os.environ["STUB_BUN_BIN"])
REPO_SOURCE = Path(os.environ["STUB_REPO_SOURCE"])
HEAD = "0123456789abcdef0123456789abcdef01234567"
WINGET_IDS = {"Git.Git": "git", "astral-sh.uv": "uv", "Oven-sh.Bun": "bun"}
UV_BIN = BUN_BIN.parent / "uvbin"


def write_stub(folder: Path, name: str) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{name}.cmd").write_text(
        f'@"{sys.executable}" "{Path(__file__).resolve()}" {name} %*\r\n', encoding="ascii")


def serve_health_once(port: int) -> None:
    class Health(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps({"ok": True}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    with http.server.HTTPServer(("127.0.0.1", port), Health) as server:
        server.handle_request()


def main(name: str, args: list[str]) -> int:
    with open(STATE / "calls.log", "a", encoding="utf-8") as log:
        log.write(json.dumps([name, *args]) + "\n")
    if name == "winget":
        time.sleep(float(os.environ.get("STUB_WINGET_SECONDS", "0")))
        if os.environ.get("STUB_WINGET_FAIL"):
            print("Installer hash does not match; this cannot be overridden when running as admin")
            return 1
        write_stub(BIN, WINGET_IDS[args[args.index("--id") + 1]])
        return 0
    if name == "uv":
        if args == ["python", "install", "3.13", "--default"]:
            if os.environ.get("STUB_UV_FAIL"):
                print("error: Failed to download https://github.com/astral-sh/python-build-standalone/releases")
                return 2
            write_stub(UV_BIN, "python")
            return 0
        if args == ["python", "dir", "--bin"]:
            print(UV_BIN)
            return 0
    if name in ("py", "python3"):
        # A launcher answers with the real python it found, as sys.executable.
        print(os.environ["STUB_PYTHON_TARGET"])
        return 0
    if name == "python":
        if args[:1] == ["-c"] and "pypdf" in args[1]:
            return 0 if (STATE / "pypdf-installed").exists() else 1
        if args[:2] == ["-m", "pip"]:
            fails = int(os.environ.get("STUB_PIP_FAILS", "0"))
            done = len(list(STATE.glob("pip-try-*")))
            (STATE / f"pip-try-{done}").touch()
            if os.environ.get("STUB_PIP_MANAGED") and "--break-system-packages" not in args:
                print("error: externally-managed-environment")
                return 1
            if done < fails:
                print("ERROR: Could not connect to pypi.org")
                return 1
            (STATE / "pypdf-installed").touch()
            return 0
        if args[:1] == ["-c"]:
            # A shim (pyenv-win, scoop) reports the python it runs, as sys.executable.
            print(os.environ.get("STUB_SHIM_TARGET", ""))
            return 0
        marker = STATE / "hook-installed"
        print("Already protected: 10 profile files and the git hooks." if marker.exists()
              else "Installed the pre-commit git hook")
        marker.touch()
        return 0
    if name == "git":
        if args[:1] == ["clone"]:
            shutil.copytree(REPO_SOURCE, args[2])
            return 0
        if "rev-parse" in args:
            print(HEAD)
            return 0
    if name == "bun":
        if args[:2] == ["add", "-g"]:
            write_stub(BUN_BIN, "agent-browser")
            return 0
        if args[:3] == ["pm", "bin", "-g"]:
            print(BUN_BIN)
            return 0
        if args[:1] == ["install"]:
            Path("node_modules").mkdir(exist_ok=True)
            return 0
        if args == ["run", "build"]:
            Path("dist").mkdir(exist_ok=True)
            Path("dist/index.html").write_text("<!doctype html>", encoding="utf-8")
            return 0
        if args == ["server\\serve.ts"]:
            # The server's console is the window start.ps1 opened; record whether a person could see it.
            import ctypes
            window = ctypes.windll.kernel32.GetConsoleWindow()
            state = "none" if not window else "visible" if ctypes.windll.user32.IsWindowVisible(window) else "hidden"
            (STATE / "server-window.txt").write_text(state, encoding="utf-8")
            serve_health_once(int(os.environ["PORT"]))
            return 0
    if name == "agent-browser" and args == ["install"]:
        # STUB_BROWSER_FAILS=2 drops the connection on the first two tries, as the real download server sometimes does.
        tries = len(list(STATE.glob("browser-try-*")))
        (STATE / f"browser-try-{tries}").touch()
        if tries < int(os.environ.get("STUB_BROWSER_FAILS", "0")):
            print("Error: error sending request for url (https://googlechromelabs.github.io/): os error 10054")
            return 1
        chrome = Path(os.environ["USERPROFILE"], ".agent-browser", "browsers", "chrome-1", "chrome.exe")
        chrome.parent.mkdir(parents=True, exist_ok=True)
        chrome.touch()
        return 0
    print(f"stub {name}: unexpected arguments {args}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
