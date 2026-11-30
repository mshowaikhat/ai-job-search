#!/usr/bin/env python3
"""Keep the profile files /setup fills in out of every git commit.

The files listed in profile_paths.json are tracked templates that /setup
overwrites with personal data. They stay at their normal paths so every tool
reads them as usual, and git is told to leave them alone:

  protect         mark every profile file skip-worktree and install the git hooks
  check           fail if a profile file is unprotected (--staged: or staged)
  update          pull the template from upstream and merge it into your files

`update` replaces `git pull`. It backs up and hash-checks every profile file
under profile/backup/ before it changes anything, records what it is doing in
profile/update-journal.json, and when run again after a crash it picks up
where the last run stopped.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
PATHS: list[str] = json.loads((HERE / "profile_paths.json").read_text(encoding="utf-8"))["paths"]
SELF = "python ui/scripts/privacy.py"
JOURNAL = Path("profile/update-journal.json")
BACKUPS = Path("profile/backup")
# Set on every git call this script makes, so the post-checkout and
# post-merge hooks do not re-protect files halfway through an update.
BUSY_ENV = "AI_JOB_SEARCH_PRIVACY_BUSY"
HOOK_MARK = "# managed-by: ai-job-search ui/scripts/privacy.py"


class Refused(Exception):
    """A plain-language reason the command stopped before changing anything."""


def git(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(
        ["git", *args], capture_output=True, text=True, encoding="utf-8",
        errors="replace", env={**os.environ, BUSY_ENV: "1"},
    )
    if check and result.returncode != 0:
        raise Refused(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result


def git_bytes(*args: str) -> bytes:
    return subprocess.run(["git", *args], capture_output=True, check=True).stdout


def rev(spec: str) -> str:
    return git("rev-parse", "--verify", "--quiet", spec).stdout.strip()


def flags() -> dict[str, str]:
    """Registry path -> its `git ls-files -v` tag; S or s means skip-worktree."""
    out = git("ls-files", "-v", "--", *PATHS).stdout
    return {line[2:]: line[0] for line in out.splitlines()}


def unprotected() -> list[str]:
    tags = flags()
    return [p for p in PATHS if tags.get(p, "?") not in ("S", "s")]


def merge_in_progress() -> bool:
    return git("rev-parse", "--verify", "--quiet", "MERGE_HEAD", check=False).returncode == 0


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# --- hooks ---------------------------------------------------------------

def hook_script(args: str, blocking: bool) -> str:
    """A sh hook that runs privacy.py; a blocking hook fails closed if it cannot."""
    busy = "" if blocking else f'[ -n "${BUSY_ENV}" ] && exit 0\n'
    give_up = (
        'echo "privacy: Python 3.10+ or ui/scripts/privacy.py is missing, so the profile '
        'check cannot run and this commit is refused." >&2\nexit 1\n'
        if blocking else "exit 0\n"
    )
    return (
        "#!/bin/sh\n"
        f"{HOOK_MARK}\n"
        f"{busy}"
        'script="$(git rev-parse --show-toplevel)/ui/scripts/privacy.py"\n'
        'if [ -f "$script" ]; then\n'
        f'  for py in "{Path(sys.executable).as_posix()}" python3 python; do\n'
        '    if "$py" -c "import sys; sys.exit(sys.version_info < (3, 10))" >/dev/null 2>&1; then\n'
        f'      exec "$py" "$script" {args}\n'
        "    fi\n"
        "  done\n"
        "fi\n"
        f"{give_up}"
    )


HOOKS = {
    "pre-commit": ("check --staged", True),
    "post-checkout": ("protect --quiet", False),
    "post-merge": ("protect --quiet", False),
}


def install_hooks() -> tuple[list[str], list[str]]:
    hooks_dir = Path(git("rev-parse", "--git-path", "hooks").stdout.strip())
    changed, problems = [], []
    for name, (args, blocking) in HOOKS.items():
        path = hooks_dir / name
        wanted = hook_script(args, blocking)
        if path.exists():
            current = path.read_text(encoding="utf-8", errors="replace")
            if HOOK_MARK not in current:
                problems.append(
                    f"A {name} hook that this tool did not write already exists at {path}; "
                    f"it was left alone. Add this line to it: {SELF} {args} || exit 1"
                )
                continue
            if current == wanted:
                continue
        hooks_dir.mkdir(parents=True, exist_ok=True)
        path.write_text(wanted, encoding="utf-8", newline="\n")
        path.chmod(0o755)
        changed.append(f"Installed the {name} git hook")
    return changed, problems


# --- protect / check -----------------------------------------------------

def protect(quiet: bool = False) -> int:
    tags = flags()
    missing = [p for p in PATHS if p not in tags]
    to_set = [p for p in PATHS if p in tags and tags[p] not in ("S", "s")]
    if to_set:
        git("update-index", "--skip-worktree", "--", *to_set)
    changed = [f"Protected {p}" for p in to_set]
    problems = [f"{p} is not tracked by git, so it cannot be protected." for p in missing]
    hook_changes, hook_problems = install_hooks()
    changed += hook_changes
    problems += hook_problems
    if not quiet:
        for line in changed or [f"Already protected: {len(PATHS)} profile files and the git hooks."]:
            print(line)
    for line in problems:
        print(line, file=sys.stderr)
    return 1 if problems else 0


def check(staged: bool) -> int:
    problems = [
        f"{p} is not protected, so git could commit your personal data in it. Run: {SELF} protect"
        for p in unprotected()
    ]
    if staged:
        diff = git("diff", "--cached", "--name-only", "--no-renames", "--", *PATHS, check=False)
        if diff.returncode != 0:
            problems.append(f"Could not read what is staged, so the commit is refused: {diff.stderr.strip()}")
        problems += [
            f"{p} is staged for commit and holds your personal data. "
            f"Unstage it with: git restore --staged {p} (then run: {SELF} protect)"
            for p in diff.stdout.split()
        ]
    for line in problems:
        print(line, file=sys.stderr)
    return 1 if problems else 0


# --- update --------------------------------------------------------------

def write_journal(journal: dict) -> None:
    tmp = JOURNAL.with_suffix(".tmp")
    tmp.write_text(json.dumps(journal, indent=2), encoding="utf-8")
    os.replace(tmp, JOURNAL)


def back_up(target: str) -> dict:
    """Copy every profile file aside and verify the copies, before anything else."""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    files = {}
    for p in PATHS:
        if not Path(p).is_file():
            raise Refused(f"{p} is missing, so the update did not start. Nothing was changed.")
        data = Path(p).read_bytes()
        dest = BACKUPS / stamp / p
        dest.parent.mkdir(parents=True, exist_ok=True)
        with open(dest, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        if sha256(dest.read_bytes()) != sha256(data):
            raise Refused(f"The backup of {p} did not match the original. Nothing was changed.")
        files[p] = {"backup": dest.as_posix(), "sha256": sha256(data), "old_blob": rev(f"HEAD:{p}")}
    journal = {"stamp": stamp, "target": target, "files": files}
    write_journal(journal)
    return journal


def read_backup(entry: dict) -> bytes:
    data = Path(entry["backup"]).read_bytes()
    if sha256(data) != entry["sha256"]:
        raise Refused(f"The backup {entry['backup']} has changed since it was made; stopping.")
    return data


def merge_upstream(journal: dict) -> str | None:
    """Merge the target with the templates in place. On failure, put everything back."""
    if merge_in_progress():
        git("merge", "--abort", check=False)
    git("update-index", "--no-skip-worktree", "--", *PATHS)
    git("checkout", "HEAD", "--", *PATHS)
    merge = git("merge", "--no-edit", "-m", "Merge template updates from upstream", journal["target"], check=False)
    if merge.returncode == 0:
        return None
    if merge_in_progress():
        git("merge", "--abort", check=False)
    for p, entry in journal["files"].items():
        Path(p).write_bytes(read_backup(entry))
    return (
        "The template update could not be merged, so it was undone and your profile "
        f"files were put back.\n{merge.stdout.strip()}\n{merge.stderr.strip()}".strip()
    )


def same_endings(template: bytes, personal: bytes) -> bytes:
    lf = template.replace(b"\r\n", b"\n")
    crlf = personal.count(b"\r\n")
    return lf.replace(b"\n", b"\r\n") if crlf and crlf * 2 >= personal.count(b"\n") else lf


def merge_personal(journal: dict) -> dict[str, str]:
    """Three-way merge each backup with the old and new template. Rerunnable."""
    results = {}
    with tempfile.TemporaryDirectory() as tmp:
        for i, (p, entry) in enumerate(journal["files"].items()):
            personal = read_backup(entry)
            new_blob = rev(f"HEAD:{p}")
            if new_blob == entry["old_blob"]:
                Path(p).write_bytes(personal)
                results[p] = "unchanged"
                continue
            ours, base, theirs = (Path(tmp) / f"{i}.{n}" for n in ("ours", "base", "theirs"))
            ours.write_bytes(personal)
            # Give the templates the personal file's own line endings. Git's
            # settings are not enough: an editor can save LF into a CRLF checkout.
            base.write_bytes(same_endings(git_bytes("cat-file", "blob", entry["old_blob"]), personal))
            theirs.write_bytes(same_endings(git_bytes("cat-file", "blob", new_blob), personal))
            merged = git(
                "merge-file", "-L", "your version", "-L", "old template", "-L", "new template",
                str(ours), str(base), str(theirs), check=False,
            )
            if not 0 <= merged.returncode < 128:
                raise Refused(f"git merge-file failed on {p}: {merged.stderr.strip()}")
            Path(p).write_bytes(ours.read_bytes())
            results[p] = "conflict" if merged.returncode else "merged"
    return results


def update(remote: str, branch: str) -> int:
    journal = json.loads(JOURNAL.read_text(encoding="utf-8")) if JOURNAL.exists() else None
    if journal:
        print("Finishing the update that was interrupted last time.")
    else:
        if merge_in_progress():
            raise Refused("A merge is already in progress. Finish or abort it before updating.")
        git("fetch", remote, branch)
        target = rev("FETCH_HEAD")
        if git("merge-base", "--is-ancestor", target, "HEAD", check=False).returncode == 0:
            print(f"Already up to date with {remote}/{branch}.")
            return protect(quiet=True)
        journal = back_up(target)

    failure, results = None, {}
    try:
        if git("merge-base", "--is-ancestor", journal["target"], "HEAD", check=False).returncode != 0:
            failure = merge_upstream(journal)
        if failure is None:
            results = merge_personal(journal)
    except BaseException:
        print(f"The update stopped early. Your files are backed up in {BACKUPS / journal['stamp']}. "
              f"Run {SELF} update again to finish it.", file=sys.stderr)
        raise
    finally:
        git("update-index", "--skip-worktree", "--", *PATHS, check=False)

    left_open = unprotected()
    if left_open:
        for p in left_open:
            print(f"{p} could not be protected again. Run: {SELF} protect", file=sys.stderr)
        return 1
    JOURNAL.unlink()
    if failure:
        print(failure, file=sys.stderr)
        return 1

    print(f"Updated from upstream. Backups of your files: {BACKUPS / journal['stamp']}")
    for label, kind in (("Merged cleanly", "merged"), ("No template change", "unchanged")):
        names = [p for p, r in results.items() if r == kind]
        if names:
            print(f"{label}: {', '.join(names)}")
    conflicts = [p for p, r in results.items() if r == "conflict"]
    if conflicts:
        print("These files hold conflict markers (<<<<<<< your version ... >>>>>>> new template) "
              "to resolve by hand: " + ", ".join(conflicts))
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    p_protect = sub.add_parser("protect", help="mark the profile files and install the git hooks")
    p_protect.add_argument("--quiet", action="store_true", help="print only problems")
    p_check = sub.add_parser("check", help="fail if a profile file could be committed")
    p_check.add_argument("--staged", action="store_true", help="also fail if one is staged")
    p_update = sub.add_parser("update", help="pull template updates without losing your data")
    p_update.add_argument("--remote", default="upstream")
    p_update.add_argument("--branch", default="master")
    args = parser.parse_args(argv)

    top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    if top.returncode != 0:
        print("Run this from inside the ai-job-search folder (a git repository).", file=sys.stderr)
        return 1
    os.chdir(top.stdout.strip())
    try:
        if args.command == "protect":
            return protect(args.quiet)
        if args.command == "check":
            return check(args.staged)
        return update(args.remote, args.branch)
    except Refused as reason:
        print(reason, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
