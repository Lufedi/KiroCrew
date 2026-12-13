"""``kirocrew config edit`` starts the editor on Windows the way the shell would.

``CreateProcess`` without a shell appends only ``.exe`` to a bare name, so ``code``
(``code.CMD``) and the default ``vi`` were never found. Faked here: ``IS_WINDOWS``,
``shutil.which`` over a ``PATHEXT`` table, and a ``Popen`` that, like ``CreateProcess``,
finds only a full path, each bound in the module that calls it. No real editor runs.
"""

from __future__ import annotations

import os
import string
from pathlib import Path
from types import SimpleNamespace

import pytest
from test_config_edit_endorses import _edit_bot_name, _run_edit, _set_bot_name

from kiro_crew import cli_config, platform_compat, windows_programs
from kiro_crew.config import KiroCrewConfig
from kiro_crew.config import loosening_provenance as lp
from kiro_crew.config.loader import config_dir, config_path, update_config_locked

_CODE_CMD = "C:/tools/VS Code/bin/code.CMD"
_FULL_PATH = "C:/tools/Notepad++/notepad++.exe"
# What ``shutil.which`` finds on the faked Windows PATH, with PATHEXT applied.
_WHICH = {"code": _CODE_CMD, _FULL_PATH: _FULL_PATH}
# A relative EDITOR batch path, and the absolute path it names from the test's folder.
_REL_CMD = "tools/ed.cmd"
# The path characters cmd.exe passes to a batch file as written: the test's own statement
# of it, so a data home below holding any other character must go relative.
_CMD_PLAIN = set(string.ascii_letters + string.digits + "\\/:._- ")


class _CreateProcess:
    """A ``Popen`` stand-in that resolves its program as ``CreateProcess`` does."""

    started: list[str] = []

    def __init__(self, args: list[str], *, cwd: Path | None = None, **_kwargs: object) -> None:
        program = args[0]
        if program not in {*_WHICH.values(), _REL_CMD, os.path.abspath(_REL_CMD)}:
            raise FileNotFoundError(2, "The system cannot find the file specified")
        self.path = Path(cwd or "") / args[1]
        if program.lower().endswith(".cmd"):
            # cmd.exe parses a .cmd launcher's arguments: nothing it reads may reach it,
            # and only a path holding such a character is handed relative to a folder.
            assert not set(args[1]) - _CMD_PLAIN, args
            assert (cwd is not None) == bool(set(str(self.path)) - _CMD_PLAIN), (args, cwd)
            assert cwd is None or Path(cwd).name == lp.RECORD_DIR_LEAF, cwd
        else:
            assert cwd is None and Path(args[1]).is_absolute(), args
        type(self).started.append(program)

    def __enter__(self) -> _CreateProcess:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def wait(self, timeout: float | None = None) -> int:
        _edit_bot_name(self.path, "Beta")
        return 0


# A plain data home, and ones whose paths hold what cmd.exe would read.
@pytest.fixture(params=["kc-home", "kc&%TEMP%^home", "kc!home", "kc=;,home", "kc(1)home"])
def windows(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, request: pytest.FixtureRequest
) -> list[str]:
    monkeypatch.setenv("KIROCREW_HOME", str(tmp_path / request.param))
    monkeypatch.setattr(lp, "enforcement_active", lambda: True)
    update_config_locked(config_path(), mutate=_set_bot_name("Alpha"))
    monkeypatch.setattr(platform_compat, "IS_WINDOWS", True)
    monkeypatch.setattr(windows_programs, "shutil", SimpleNamespace(which=_WHICH.get))
    monkeypatch.setattr(cli_config, "subprocess", SimpleNamespace(Popen=_CreateProcess))
    monkeypatch.setattr(_CreateProcess, "started", [])
    return _CreateProcess.started


@pytest.mark.parametrize("editor", ["code", _FULL_PATH])
def test_a_cmd_launcher_or_a_full_path_starts_and_saves(
    windows: list[str], monkeypatch: pytest.MonkeyPatch, editor: str
) -> None:
    monkeypatch.setenv("EDITOR", editor)

    try:
        _run_edit()
    except SystemExit as exc:
        assert exc.code in (0, None)

    assert windows == [_WHICH[editor]]
    assert KiroCrewConfig.load().agent.bot_name == "Beta"


def test_a_relative_batch_editor_starts_from_where_it_was_named(
    windows: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("EDITOR", _REL_CMD)

    try:
        _run_edit()
    except SystemExit as exc:
        assert exc.code in (0, None)

    # Handed relative to the provenance folder, it is made absolute first.
    moved = bool(set(str(config_dir())) - _CMD_PLAIN)
    assert windows == [os.path.abspath(_REL_CMD) if moved else _REL_CMD]
    assert KiroCrewConfig.load().agent.bot_name == "Beta"


@pytest.mark.parametrize("editor", [None, "code --wait", "notepad_missing"])
def test_an_editor_that_cannot_start_prints_one_line_and_exits_1(
    windows: list[str],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    editor: str | None,
) -> None:
    if editor is None:
        monkeypatch.delenv("EDITOR", raising=False)
    else:
        monkeypatch.setenv("EDITOR", editor)
    before = config_path().read_bytes()

    with pytest.raises(SystemExit) as exc:
        _run_edit()

    assert exc.value.code == 1
    err = capsys.readouterr().err.strip().splitlines()
    assert len(err) == 1
    assert repr(editor or "vi") in err[0]
    assert "EDITOR" in err[0]
    assert windows == []
    assert config_path().read_bytes() == before
    assert not list((config_dir() / lp.RECORD_DIR_LEAF).glob("edit-*"))


def test_no_character_cmd_exe_reads_counts_as_plain() -> None:
    # Each on its own: a data home holding only one of them must still go relative.
    for char in "&^%!(),;=":
        assert char not in windows_programs._CMD_PLAIN, char


def test_posix_starts_the_name_as_given(
    windows: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(platform_compat, "IS_WINDOWS", False)
    no_lookup = SimpleNamespace(which=lambda _name: pytest.fail("POSIX must not look it up"))
    monkeypatch.setattr(windows_programs, "shutil", no_lookup)
    monkeypatch.setenv("EDITOR", "code")

    with pytest.raises(FileNotFoundError):
        _run_edit()

    assert windows == []
