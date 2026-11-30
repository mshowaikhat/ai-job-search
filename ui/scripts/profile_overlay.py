"""Claude Code hook that keeps personal data in the gitignored profile/ folder.

Tracked files listed in profile_overlay.json stay placeholder templates. Every
Read, Edit or Write of a listed path is redirected to its copy under profile/,
created from the tracked file on first access.

Modes:
  pretooluse     PreToolUse hook: rewrite file_path to the profile/ copy.
  session-start  SessionStart hook: print profile/CLAUDE.md as extra context.

Any internal error exits 0 with nothing printed, so a hook bug never blocks work.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

REGISTRY = Path(__file__).with_suffix(".json")
TOOLS = {"Read", "Edit", "Write"}


def project_dir(event):
    return Path(os.environ.get("CLAUDE_PROJECT_DIR") or event.get("cwd") or os.getcwd())


def normalise(path):
    return path.replace("\\", "/").casefold()


def listed_path(file_path, project, paths):
    target = Path(file_path)
    if not target.is_absolute():
        target = project / target
    rel = normalise(os.path.relpath(os.path.abspath(target), os.path.abspath(project)))
    return next((p for p in paths if normalise(p) == rel), None)


def ensure_copy(project, root, path):
    copy = project / root / path
    if copy.exists():
        return copy
    tracked = project / path
    blob = subprocess.run(
        ["git", "hash-object", str(tracked)],
        cwd=project, capture_output=True, text=True, check=True,
    ).stdout.strip()
    copy.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(tracked, copy)
    base_file = project / root / ".base.json"
    base = json.loads(base_file.read_text(encoding="utf-8")) if base_file.exists() else {}
    base[path] = blob
    base_file.write_text(json.dumps(base, indent=2) + "\n", encoding="utf-8")
    return copy


def pretooluse(event):
    tool_input = event.get("tool_input") or {}
    file_path = tool_input.get("file_path")
    if event.get("tool_name") not in TOOLS or not file_path:
        return
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    project = project_dir(event)
    path = listed_path(file_path, project, registry["paths"])
    if path is None:
        return
    copy = ensure_copy(project, registry["root"], path)
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "updatedInput": {**tool_input, "file_path": str(copy.resolve())},
        }
    }))


def session_start(event):
    root = json.loads(REGISTRY.read_text(encoding="utf-8"))["root"]
    profile = project_dir(event) / root / "CLAUDE.md"
    if not profile.exists():
        return
    print(
        "The candidate profile in the tracked CLAUDE.md is a placeholder template; "
        f"the real profile from {root}/CLAUDE.md follows.\n"
        + profile.read_text(encoding="utf-8")
    )


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        mode = sys.argv[1]
        raw = sys.stdin.read()
        event = json.loads(raw) if raw.strip() else {}
        if mode == "pretooluse":
            pretooluse(event)
        elif mode == "session-start":
            session_start(event)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
