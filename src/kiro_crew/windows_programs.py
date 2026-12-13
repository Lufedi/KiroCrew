"""Starting a program someone chose on Windows, where ``CreateProcess`` finds only ``.exe``.

The task runner's test command and ``kirocrew config edit``'s editor use it.
"""

from __future__ import annotations

import ntpath
import os
import shutil
import string
from pathlib import Path

from kiro_crew import platform_compat

_WINDOWS_BATCH_SUFFIXES = (".cmd", ".bat")
# The path characters known to reach a batch file as written; a path holding any other
# goes relative. cmd.exe reads ``& ^ % ! ( )``, splits an unquoted ``%1`` at ``= ; ,``,
# and maps non-ASCII through the code page; space is quoted.
_CMD_PLAIN = frozenset(string.ascii_letters + string.digits + "\\/:._- ")


def windows_batch_argv(argv: list[str]) -> list[str] | None:
    """*argv* with its bare program replaced by the batch file it names, or None.

    Only an absolute hit counts (an empty or relative ``PATH`` entry makes
    ``which`` answer from the working folder), and only a ``.cmd`` or ``.bat``
    (CreateProcess cannot start a ``.js`` or ``.vbs``).
    """
    program = argv[0]
    if not platform_compat.IS_WINDOWS or ntpath.dirname(program):
        return None
    found = shutil.which(program)
    if found and ntpath.isabs(found) and found.lower().endswith(_WINDOWS_BATCH_SUFFIXES):
        return [found, *argv[1:]]
    return None


def editor_launch(editor: str, path: Path, anchor: Path) -> tuple[list[str], Path | None]:
    """The argv and working folder that start *editor* on the file at *path*.

    On Windows a bare name that ``PATH`` resolves to a ``.cmd`` or ``.bat`` starts by its
    absolute path, so a launcher such as ``code`` is found. ``cmd.exe`` runs a batch file
    and parses its arguments, so a path holding a character outside ``_CMD_PLAIN`` goes
    relative to *anchor*, a folder above it that outlives the edit, which is the working
    folder.
    """
    if not platform_compat.IS_WINDOWS:
        return [editor, str(path)], None
    program = (windows_batch_argv([editor]) or [editor])[0]
    if program.lower().endswith(_WINDOWS_BATCH_SUFFIXES) and set(str(path)) - _CMD_PLAIN:
        # shortcut: cmd.exe refuses a UNC working directory, so a UNC data home holding
        # another character still fails; add a batch-safe launch if that is reported.
        cwd = anchor
        if not ntpath.isabs(program):  # a relative EDITOR path must not move with cwd
            program = os.path.abspath(program)
        return [program, str(path.relative_to(cwd))], cwd
    return [program, str(path)], None
