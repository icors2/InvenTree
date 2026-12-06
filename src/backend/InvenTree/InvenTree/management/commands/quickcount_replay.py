"""Re-run placard parsing on saved snap debug captures."""

from __future__ import annotations

import json
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from plugin.builtin.barcodes.placard_ocr import ocr_placard_image_bytes
from plugin.builtin.barcodes.placard_read import read_placard_still
from plugin.builtin.barcodes.shop_floor_barcode import DEFAULT_ORDER_REF_REGEX


class Command(BaseCommand):
    """Replay placard parsing on saved snap debug filesystem captures."""

    help = 'Re-run placard / OCR parsing on saved snap debug capture files'

    def add_arguments(self, parser):
        """Register path and optional user id."""
        parser.add_argument(
            'path',
            type=str,
            help='Path to a snap debug directory or a single .json sidecar file',
        )
        parser.add_argument(
            '--user',
            type=int,
            default=None,
            help='User id for permission checks (defaults to sidecar user_id or first superuser)',
        )

    def handle(self, *args, **options):
        """Print a parse summary for each sidecar in the given path."""
        path = Path(options['path']).expanduser().resolve()
        if path.is_file():
            sidecars = [path] if path.suffix == '.json' else []
        elif path.is_dir():
            sidecars = sorted(path.glob('*.json'))
        else:
            raise CommandError(f'Path not found: {path}')

        if not sidecars:
            raise CommandError('No .json snap debug sidecars found')

        User = get_user_model()
        fallback_user = User.objects.filter(is_superuser=True).order_by('pk').first()

        for meta_path in sidecars:
            self._replay_one(
                meta_path, user_id=options['user'], fallback_user=fallback_user
            )

    def _replay_one(self, meta_path: Path, user_id: int | None, fallback_user):
        try:
            sidecar = json.loads(meta_path.read_text(encoding='utf-8'))
        except (OSError, json.JSONDecodeError) as exc:
            self.stderr.write(f'{meta_path.name}: cannot read sidecar ({exc})\n')
            return

        image_name = sidecar.get('image_file') or meta_path.with_suffix('').name
        image_path = meta_path.parent / image_name
        if not image_path.is_file():
            for candidate in meta_path.parent.glob(f'{meta_path.stem}.*'):
                if candidate.suffix.lower() in ('.jpg', '.jpeg', '.png'):
                    image_path = candidate
                    break

        if not image_path.is_file():
            self.stderr.write(f'{meta_path.name}: image file missing\n')
            return

        User = get_user_model()
        uid = user_id or sidecar.get('user_id')
        user = User.objects.filter(pk=uid).first() if uid else None
        if user is None:
            user = fallback_user
        if user is None:
            raise CommandError('No user available for replay (use --user)')

        data = image_path.read_bytes()
        endpoint = sidecar.get('endpoint', '')
        request_meta = sidecar.get('request') or {}

        self.stdout.write(f'=== {image_path.name} ({endpoint}) ===')
        self.stdout.write(
            f'saved: {sidecar.get("timestamp")} user={sidecar.get("user_id")} '
            f'bytes={sidecar.get("received", {}).get("bytes")} '
            f'size={sidecar.get("received", {}).get("width")}x{sidecar.get("received", {}).get("height")}'
        )

        if endpoint == 'ocr-qty':
            qty, raw_text = ocr_placard_image_bytes(data)
            self.stdout.write(f'replay qty={qty!r} raw_text_len={len(raw_text or "")}')
            return

        payload = read_placard_still(
            data,
            user,
            DEFAULT_ORDER_REF_REGEX,
            crop=request_meta.get('crop'),
            expect=request_meta.get('expect'),
            crop_retry=bool(request_meta.get('crop_retry')),
        )
        barcodes = [entry.get('text') for entry in payload.get('barcodes', [])]
        self.stdout.write(f'replay barcodes={barcodes!r}')
        if payload.get('part'):
            self.stdout.write(f'  part pk={payload["part"].get("pk")}')
        if payload.get('stocklocation'):
            self.stdout.write(f'  location pk={payload["stocklocation"].get("pk")}')
        if payload.get('order_ref'):
            self.stdout.write(f'  order_ref={payload["order_ref"]!r}')
        if payload.get('qty') is not None:
            self.stdout.write(f'  qty={payload["qty"]}')
        if payload.get('error'):
            self.stdout.write(f'  error={payload["error"]!r}')
