"""Tesseract driver for placard OCR (one OpenMP thread per subprocess)."""

from __future__ import annotations

import os
import shlex
import subprocess
import sys
from errno import ENOENT
from typing import Any

# Tesseract is often linked with OpenMP. Without a per-process limit, concurrent
# placard scans each spawn multi-threaded workers and oversubscribe the CPU.
_TESSERACT_OMP_THREAD_LIMIT = '1'


def tesseract_subprocess_env() -> dict[str, str]:
    """Build subprocess environment with OpenMP capped to a single thread."""
    env = os.environ.copy()
    env['OMP_THREAD_LIMIT'] = _TESSERACT_OMP_THREAD_LIMIT
    # Some OpenMP builds also honour OMP_NUM_THREADS when OMP_THREAD_LIMIT is unset.
    env['OMP_NUM_THREADS'] = _TESSERACT_OMP_THREAD_LIMIT
    return env


def _subprocess_popen_kwargs() -> dict[str, Any]:
    """Match pytesseract subprocess behaviour, but with placard OCR env."""
    kwargs: dict[str, Any] = {
        'stdin': subprocess.PIPE,
        'stderr': subprocess.PIPE,
        'stdout': subprocess.PIPE,
        'env': tesseract_subprocess_env(),
    }
    if hasattr(subprocess, 'STARTUPINFO'):
        kwargs['startupinfo'] = subprocess.STARTUPINFO()
        kwargs['startupinfo'].dwFlags |= subprocess.STARTF_USESHOWWINDOW
        kwargs['startupinfo'].wShowWindow = subprocess.SW_HIDE
    return kwargs


def _run_tesseract_single_thread(
    input_filename: str,
    output_filename_base: str,
    extension: str,
    lang: str | None,
    config: str = '',
    nice: int = 0,
    timeout: float | int = 0,
) -> None:
    """Run the tesseract CLI once (pytesseract-compatible signature)."""
    from pytesseract.pytesseract import (
        TesseractError,
        TesseractNotFoundError,
        get_errors,
        tesseract_cmd,
        timeout_manager,
    )

    cmd_args: list[str] = []
    not_windows = sys.platform != 'win32'

    if not_windows and nice != 0:
        cmd_args += ['nice', '-n', str(nice)]

    cmd_args.append(tesseract_cmd)
    cmd_args.append(input_filename)
    cmd_args.append(output_filename_base)

    if lang is not None:
        cmd_args += ['-l', lang]

    if config:
        cmd_args += shlex.split(config, posix=not_windows)

    for piece in extension.split():
        if piece not in {'box', 'osd', 'tsv', 'xml'}:
            cmd_args.append(piece)

    try:
        proc = subprocess.Popen(cmd_args, **_subprocess_popen_kwargs())
    except OSError as exc:
        if exc.errno != ENOENT:
            raise
        raise TesseractNotFoundError() from exc

    with timeout_manager(proc, timeout) as error_string:
        if proc.returncode:
            raise TesseractError(proc.returncode, get_errors(error_string))


def image_to_string(
    image,
    *,
    lang: str | None = None,
    config: str = '',
    nice: int = 0,
    timeout: float | int = 0,
) -> str:
    """OCR an image to text; each Tesseract subprocess uses one CPU thread."""
    from os import extsep

    from pytesseract.pytesseract import _read_output, save

    with save(image) as (temp_name, input_filename):
        kwargs = {
            'input_filename': input_filename,
            'output_filename_base': temp_name,
            'extension': 'txt',
            'lang': lang,
            'config': config,
            'nice': nice,
            'timeout': timeout,
        }
        _run_tesseract_single_thread(**kwargs)
        return _read_output(f'{kwargs["output_filename_base"]}{extsep}txt')
