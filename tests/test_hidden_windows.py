"""No test opens a console window: conftest.py hides every subprocess, and nothing spawns around it."""
import re
import subprocess
import sys
from pathlib import Path

import pytest

TESTS = Path(__file__).resolve().parent
# Ways to start a process that skip subprocess.Popen, so conftest.py cannot hide their window.
AROUND_POPEN = re.compile(r"\bos\.(system|popen|startfile|spawn\w*|exec\w*)\(|CREATE_NEW_CONSOLE")


def spawns_around_popen(src: str) -> list[str]:
    return [f"{m.group(0)} at line {src.count(chr(10), 0, m.start()) + 1}" for m in AROUND_POPEN.finditer(src)]


def test_a_spawn_around_popen_is_caught():
    assert spawns_around_popen('import os\nos.system("dir")') == ["os.system( at line 2"]
    assert spawns_around_popen("subprocess.run(['git'], creationflags=subprocess.CREATE_NEW_CONSOLE)") == [
        "CREATE_NEW_CONSOLE at line 1"]
    assert spawns_around_popen("subprocess.run(['git'], check=True)") == []


def test_no_test_spawns_around_popen():
    missing = [f"{path.relative_to(TESTS)}: {site}" for path in sorted(TESTS.rglob("*.py")) if path != Path(__file__).resolve()
               for site in spawns_around_popen(path.read_text(encoding="utf-8"))]
    assert missing == []


@pytest.mark.skipif(sys.platform != "win32", reason="console windows are a Windows thing")
def test_a_subprocess_started_without_flags_has_no_console_window():
    probe = "import ctypes; print(ctypes.windll.kernel32.GetConsoleWindow())"
    done = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, check=True)
    assert done.stdout.strip() == "0"
