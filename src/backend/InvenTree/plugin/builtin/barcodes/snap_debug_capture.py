"""Opt-in filesystem capture of placard snap uploads for operator verification."""

from __future__ import annotations

import io
import json
import os
import time
import uuid
from pathlib import Path
from typing import Any

from django.conf import settings

import structlog

logger = structlog.get_logger('inventree')

ENV_SNAP_DEBUG_DIR = 'INVENTREE_SNAP_DEBUG_DIR'


def _truthy(value) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return False
    return str(value).strip().lower() in ('1', 'true', 'yes', 'on')


def _forbidden_path_roots() -> list[Path]:
    roots: list[Path] = [
        Path(settings.MEDIA_ROOT).resolve(),
        Path(settings.BASE_DIR).resolve(),
    ]
    static_root = getattr(settings, 'STATIC_ROOT', None)
    if static_root:
        roots.append(Path(static_root).resolve())
    web_static = Path(settings.BASE_DIR).joinpath('..', 'web', 'static').resolve()
    roots.append(web_static)
    return roots


def resolve_snap_debug_directory(plugin) -> Path | None:
    """Return an absolute writable directory, or None if capture is not configured."""
    env_path = os.environ.get(ENV_SNAP_DEBUG_DIR, '').strip()
    setting_path = ''
    if plugin is not None:
        setting_path = str(
            plugin.get_setting('SNAP_DEBUG_DIR', backup_value='') or ''
        ).strip()

    raw = env_path or setting_path
    if not raw:
        return None

    path = Path(raw).expanduser()
    if not path.is_absolute():
        logger.warning('snap_debug: directory must be absolute', path=raw)
        return None

    path = path.resolve()
    for root in _forbidden_path_roots():
        try:
            path.relative_to(root)
            logger.warning(
                'snap_debug: directory must be outside served/media paths',
                path=str(path),
                forbidden=str(root),
            )
            return None
        except ValueError:
            continue

    try:
        path.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        logger.warning(
            'snap_debug: cannot create directory', path=str(path), error=str(exc)
        )
        return None

    if not path.is_dir():
        return None
    return path


def snap_debug_capture_enabled(plugin) -> bool:
    """Return True when capture is enabled and a safe directory is configured."""
    if plugin is None or not _truthy(
        plugin.get_setting('SNAP_DEBUG_CAPTURE', backup_value=False)
    ):
        return False
    return resolve_snap_debug_directory(plugin) is not None


def parse_snap_client_meta(request) -> dict[str, Any]:
    """Decode optional JSON client metadata from the upload form."""
    raw = (request.POST.get('snap_client_meta') or '').strip()
    if not raw:
        return {}
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {'parse_error': 'invalid_snap_client_meta'}


def image_info_from_bytes(data: bytes, content_type: str | None) -> dict[str, Any]:
    """Measure uploaded bytes and decoded image dimensions when possible."""
    info: dict[str, Any] = {'bytes': len(data), 'content_type': content_type or ''}
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as image:
            info['width'] = image.width
            info['height'] = image.height
            info['format'] = image.format or ''
    except Exception as exc:
        info['image_error'] = str(exc)
    return info


def _extension_for_bytes(data: bytes, content_type: str | None) -> str:
    if content_type and 'png' in content_type.lower():
        return '.png'
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        return '.png'
    return '.jpg'


def _prune_snap_debug_entries(directory: Path, max_entries: int) -> None:
    if max_entries < 1:
        return
    json_files = sorted(directory.glob('*.json'), key=lambda p: p.stat().st_mtime)
    excess = len(json_files) - max_entries
    for meta_path in json_files[:excess]:
        stem = meta_path.stem
        for path in directory.glob(f'{stem}.*'):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                logger.debug('snap_debug: prune unlink failed', path=str(path))


def save_snap_debug_capture(
    *,
    plugin,
    request,
    endpoint: str,
    image_bytes: bytes,
    content_type: str | None,
    parse_result: dict[str, Any],
    timing_ms: float,
    request_meta: dict[str, Any] | None = None,
) -> None:
    """Persist image + JSON sidecar; never raise to the HTTP handler."""
    if not snap_debug_capture_enabled(plugin):
        return

    directory = resolve_snap_debug_directory(plugin)
    if directory is None:
        return

    try:
        max_entries = int(plugin.get_setting('SNAP_DEBUG_MAX_ENTRIES', backup_value=50))
    except (TypeError, ValueError):
        max_entries = 50

    try:
        stamp = time.strftime('%Y%m%dT%H%M%S', time.gmtime())
        stem = f'{stamp}Z-u{request.user.pk}-{endpoint}-{uuid.uuid4().hex[:8]}'
        ext = _extension_for_bytes(image_bytes, content_type)
        image_path = directory / f'{stem}{ext}'
        meta_path = directory / f'{stem}.json'

        image_path.write_bytes(image_bytes)

        sidecar = {
            'timestamp': stamp + 'Z',
            'user_id': request.user.pk,
            'endpoint': endpoint,
            'user_agent': (request.META.get('HTTP_USER_AGENT') or '')[:512],
            'client_meta': parse_snap_client_meta(request),
            'received': image_info_from_bytes(image_bytes, content_type),
            'request': request_meta or {},
            'parse_result': parse_result,
            'timing_ms': round(timing_ms, 2),
            'image_file': image_path.name,
        }
        meta_path.write_text(
            json.dumps(sidecar, indent=2, default=str), encoding='utf-8'
        )
        _prune_snap_debug_entries(directory, max_entries)
    except Exception as exc:
        logger.debug('snap_debug: save failed', error=str(exc), endpoint=endpoint)
