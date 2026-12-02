#!/usr/bin/env python3
"""Generate the OpenCode wiring from the Claude Code sources.

OpenCode does not read .claude/commands/ or .claude/agents/. This script writes:
  opencode.json            CLAUDE.md, the private profile/CLAUDE.md and every .claude/rules/*.md as instructions, and
                           one command per .claude/commands/*.md, as {file:...} so the prompt text is not copied
  .opencode/agents/*.md    one subagent per .claude/agents/*.md, same body, Claude tools mapped to OpenCode permissions

Usage:
  python tools/opencode_sync.py          write the files
  python tools/opencode_sync.py --check  exit 1 if any generated file is missing or stale
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Claude Code tool name -> OpenCode permission keys it grants.
TOOL_PERMISSIONS = {
    "Read": ["read"],
    "Edit": ["edit"],
    "Write": ["edit"],
    "Glob": ["glob", "list"],
    "Grep": ["grep"],
    "WebFetch": ["webfetch"],
    "WebSearch": ["websearch"],
    "Bash": ["bash"],
}
# Every key a subagent gets a decision for; anything its Claude tools list does not grant is denied.
PERMISSION_KEYS = ["read", "edit", "glob", "grep", "list", "bash", "task", "webfetch", "websearch", "todowrite", "skill"]


def frontmatter(text: str) -> tuple[dict[str, str], str]:
    """Split single-line `key: value` frontmatter from the body."""
    m = re.match(r"---\n(.*?)\n---\n", text, re.S)
    if not m:
        return {}, text
    fields = dict(line.split(": ", 1) for line in m.group(1).splitlines() if ": " in line)
    return fields, text[m.end():]


def command_description(path: Path) -> str:
    title = path.read_text(encoding="utf-8").splitlines()[0]
    return title.split(" - ", 1)[1].strip() if " - " in title else title.lstrip("# ").strip()


def bash_allow_patterns(root: Path) -> list[str]:
    """The workspace's Bash allow list, `Bash(cmd:*)` -> `cmd*` in OpenCode's wildcard syntax.

    Reads the committed settings.json, so a private local copy never decides the tracked output;
    outside a git checkout (the test fixtures) it reads the working file."""
    shown = subprocess.run(
        ["git", "-C", str(root), "show", "HEAD:./.claude/settings.json"], capture_output=True, encoding="utf-8"
    )
    text = shown.stdout if shown.returncode == 0 else (root / ".claude" / "settings.json").read_text(encoding="utf-8")
    settings = json.loads(text)
    out = []
    for rule in settings.get("permissions", {}).get("allow", []):
        m = re.fullmatch(r"Bash\((.+?)(:\*)?\)", rule)
        if m:
            out.append(m.group(1) + ("*" if m.group(2) else ""))
    return out


def q(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)  # a JSON string is a valid YAML scalar


def agent_file(root: Path, path: Path, bash_patterns: list[str]) -> str:
    fields, body = frontmatter(path.read_text(encoding="utf-8"))
    granted = {key for tool in fields.get("tools", "").split(",") for key in TOOL_PERMISSIONS.get(tool.strip(), [])}
    lines = ["---", f"description: {q(fields['description'])}", "mode: subagent", "permission:"]
    for key in PERMISSION_KEYS:
        if key == "bash" and key in granted:
            lines.append("  bash:")
            lines.append('    "*": deny')
            lines += [f"    {q(p)}: allow" for p in bash_patterns]
        else:
            lines.append(f"  {key}: {'allow' if key in granted else 'deny'}")
    lines.append("---")
    source = path.relative_to(root).as_posix()
    note = f"<!-- Generated from {source} by tools/opencode_sync.py. Edit the source, then rerun the script. -->\n"
    return "\n".join(lines) + "\n" + note + body


def expected(root: Path) -> dict[Path, str]:
    commands = sorted((root / ".claude" / "commands").glob("*.md"))
    rules = sorted((root / ".claude" / "rules").glob("*.md"))
    config = {
        "$schema": "https://opencode.ai/config.json",
        # OpenCode has no hook to swap in the private profile, so it loads the copy /setup writes beside the template;
        # until that exists the path matches nothing. .claude/rules/job-search-app.md says which of the two is real.
        "instructions": ["CLAUDE.md", "profile/CLAUDE.md", *(p.relative_to(root).as_posix() for p in rules)],
        "command": {
            p.stem: {"template": f"{{file:.claude/commands/{p.name}}}", "description": command_description(p)}
            for p in commands
        },
    }
    files = {root / "opencode.json": json.dumps(config, indent=2, ensure_ascii=False) + "\n"}
    patterns = bash_allow_patterns(root)
    for p in sorted((root / ".claude" / "agents").glob("*.md")):
        files[root / ".opencode" / "agents" / p.name] = agent_file(root, p, patterns)
    return files


def stale(root: Path) -> list[str]:
    files = expected(root)
    problems = [
        f"{p.relative_to(root).as_posix()} is missing or out of date"
        for p, text in files.items()
        if not p.exists() or p.read_text(encoding="utf-8") != text
    ]
    extra = set((root / ".opencode" / "agents").glob("*.md")) - set(files)
    problems +=[f"{p.relative_to(root).as_posix()} has no source in .claude/agents/" for p in sorted(extra)]
    return problems


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="fail if a generated file is missing or stale")
    ap.add_argument("--root", type=Path, default=ROOT)
    a = ap.parse_args()
    root = a.root.resolve()
    if a.check:
        problems = stale(root)
        for p in problems:
            print(f"opencode_sync: {p}; run python tools/opencode_sync.py", file=sys.stderr)
        return 1 if problems else 0
    for path, text in expected(root).items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
