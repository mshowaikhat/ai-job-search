"""Every process a test starts on Windows runs without a console window.

A console program started by a process that has no console of its own (an agent's runner, an IDE) opens a
new console window, which flashes on the taskbar. subprocess.run, check_output, call and asyncio all go
through subprocess.Popen, so it gets CREATE_NO_WINDOW here unless a call sets its own creationflags.
tests/test_hidden_windows.py proves it and fails on spawns that go around Popen.
"""
import subprocess
import sys

if sys.platform == "win32":
    _popen_init = subprocess.Popen.__init__

    def _init_without_window(self, *args, **kwargs):
        if not kwargs.get("creationflags"):
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        _popen_init(self, *args, **kwargs)

    subprocess.Popen.__init__ = _init_without_window
