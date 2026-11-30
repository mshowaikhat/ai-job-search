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
from pathlib import Path

STATE = Path(os.environ["STUB_STATE"])
BIN = Path(os.environ["STUB_BIN"])
BUN_BIN = Path(os.environ["STUB_BUN_BIN"])
REPO_SOURCE = Path(os.environ["STUB_REPO_SOURCE"])
HEAD = "0123456789abcdef0123456789abcdef01234567"
WINGET_IDS = {"Git.Git": "git", "Python.Python.3.13": "python", "Oven-sh.Bun": "bun"}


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
        if os.environ.get("STUB_WINGET_FAIL"):
            print("Installer hash does not match; this cannot be overridden when running as admin")
            return 1
        write_stub(BIN, WINGET_IDS[args[args.index("--id") + 1]])
        return 0
    if name == "python":
        if args[:1] == ["-c"]:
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
            serve_health_once(int(os.environ["PORT"]))
            return 0
    if name == "agent-browser" and args == ["install"]:
        chrome = Path(os.environ["USERPROFILE"], ".agent-browser", "browsers", "chrome-1", "chrome.exe")
        chrome.parent.mkdir(parents=True, exist_ok=True)
        chrome.touch()
        return 0
    print(f"stub {name}: unexpected arguments {args}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
