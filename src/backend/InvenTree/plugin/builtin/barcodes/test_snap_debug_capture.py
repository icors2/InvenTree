"""Tests for opt-in snap debug capture (synthetic images only)."""

from __future__ import annotations

import json
import tempfile
from io import StringIO
from pathlib import Path
from unittest.mock import Mock

from django.core.management import call_command
from django.test import RequestFactory, TestCase

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part
from plugin import registry
from plugin.builtin.barcodes.snap_debug_capture import (
    ENV_SNAP_DEBUG_DIR,
    resolve_snap_debug_directory,
    save_snap_debug_capture,
    snap_debug_capture_enabled,
)
from plugin.builtin.barcodes.test_shop_floor_barcode import (
    PLUGIN_SLUG,
    _synthetic_code128_jpeg,
)


class SnapDebugPathTests(TestCase):
    """Directory resolution and safety checks."""

    def test_unset_directory_disables_capture(self):
        """Missing directory keeps capture off even when the flag is set."""
        plugin = Mock()
        plugin.get_setting.side_effect = lambda key, backup_value=None: {
            'SNAP_DEBUG_CAPTURE': True,
            'SNAP_DEBUG_DIR': '',
        }.get(key, backup_value)
        self.assertIsNone(resolve_snap_debug_directory(plugin))
        self.assertFalse(snap_debug_capture_enabled(plugin))

    def test_forbidden_under_media_root(self):
        """Reject directories under MEDIA_ROOT."""
        from django.conf import settings

        plugin = Mock()
        bad = str(Path(settings.MEDIA_ROOT).joinpath('snap-debug'))
        plugin.get_setting.side_effect = lambda key, backup_value=None: {
            'SNAP_DEBUG_CAPTURE': True,
            'SNAP_DEBUG_DIR': bad,
        }.get(key, backup_value)
        self.assertIsNone(resolve_snap_debug_directory(plugin))


class ShopFloorSnapDebugCaptureTests(InvenTreeAPITestCase):
    """Save, prune, and replay using synthetic barcodes only."""

    roles = ['part.view', 'stock.view', 'stock_location.view', 'stock.change']

    @classmethod
    def setUpTestData(cls):
        """Enable plugin and synthetic part for replay."""
        super().setUpTestData()
        registry.set_plugin_states({PLUGIN_SLUG: True, 'inventreebarcode': False})
        Part.objects.create(
            name='Snap debug test part', description='', IPN='SNAP-IPN-77'
        )

    def setUp(self):
        """Point plugin settings at a temp debug directory."""
        super().setUp()
        self._tmp = tempfile.TemporaryDirectory()
        self.debug_dir = Path(self._tmp.name).resolve()
        plugin = registry.get_plugin(PLUGIN_SLUG)
        plugin.set_setting('SNAP_DEBUG_CAPTURE', True)
        plugin.set_setting('SNAP_DEBUG_DIR', str(self.debug_dir))
        plugin.set_setting('SNAP_DEBUG_MAX_ENTRIES', 2)

    def tearDown(self):
        """Reset plugin snap debug settings and remove temp dir."""
        plugin = registry.get_plugin(PLUGIN_SLUG)
        plugin.set_setting('SNAP_DEBUG_CAPTURE', False)
        plugin.set_setting('SNAP_DEBUG_DIR', '')
        self._tmp.cleanup()
        super().tearDown()

    def _post_save(self, jpeg: bytes, *, endpoint='read-placard', client_meta=''):
        factory = RequestFactory()
        request = factory.post(
            '/plugin/shopfloorbarcode/read-placard/',
            data={'snap_client_meta': client_meta, 'expect': 'part'},
        )
        request.user = self.user
        request.META['HTTP_USER_AGENT'] = 'snap-debug-test'
        plugin = registry.get_plugin(PLUGIN_SLUG)
        save_snap_debug_capture(
            plugin=plugin,
            request=request,
            endpoint=endpoint,
            image_bytes=jpeg,
            content_type='image/jpeg',
            parse_result={'barcodes': [{'text': 'SYNTH'}]},
            timing_ms=1.25,
            request_meta={'expect': 'part'},
        )

    def test_save_creates_image_and_sidecar(self):
        """Enabled capture writes matching image and JSON files."""
        jpeg = _synthetic_code128_jpeg('SNAP-IPN-77')
        meta = json.dumps({'captureWidth': 640, 'captureHeight': 480})
        self._post_save(jpeg, client_meta=meta)
        json_files = list(self.debug_dir.glob('*.json'))
        self.assertEqual(len(json_files), 1)
        sidecar = json.loads(json_files[0].read_text(encoding='utf-8'))
        self.assertEqual(sidecar['endpoint'], 'read-placard')
        self.assertEqual(sidecar['user_id'], self.user.pk)
        self.assertEqual(sidecar['client_meta']['captureWidth'], 640)
        self.assertEqual(sidecar['received']['bytes'], len(jpeg))
        image_path = self.debug_dir / sidecar['image_file']
        self.assertTrue(image_path.is_file())
        self.assertEqual(image_path.read_bytes(), jpeg)

    def test_prune_keeps_only_max_entries(self):
        """Oldest entries are removed when exceeding SNAP_DEBUG_MAX_ENTRIES."""
        jpeg = _synthetic_code128_jpeg('SNAP-IPN-77')
        for _ in range(3):
            self._post_save(jpeg)
        self.assertEqual(len(list(self.debug_dir.glob('*.json'))), 2)
        self.assertEqual(len(list(self.debug_dir.glob('*.jpg'))), 2)

    def test_save_noop_when_disabled(self):
        """SNAP_DEBUG_CAPTURE off writes nothing."""
        plugin = registry.get_plugin(PLUGIN_SLUG)
        plugin.set_setting('SNAP_DEBUG_CAPTURE', False)
        jpeg = _synthetic_code128_jpeg('SNAP-IPN-77')
        self._post_save(jpeg)
        self.assertEqual(len(list(self.debug_dir.glob('*.json'))), 0)

    def test_env_dir_override(self):
        """INVENTREE_SNAP_DEBUG_DIR overrides the plugin directory setting."""
        import os

        with tempfile.TemporaryDirectory() as env_dir:
            os.environ[ENV_SNAP_DEBUG_DIR] = env_dir
            try:
                plugin = registry.get_plugin(PLUGIN_SLUG)
                plugin.set_setting('SNAP_DEBUG_DIR', '/should-not-use')
                resolved = resolve_snap_debug_directory(plugin)
                self.assertEqual(resolved, Path(env_dir).resolve())
            finally:
                os.environ.pop(ENV_SNAP_DEBUG_DIR, None)

    def test_quickcount_replay_command(self):
        """Management command replays parser output for a saved sidecar."""
        jpeg = _synthetic_code128_jpeg('SNAP-IPN-77')
        self._post_save(jpeg)
        meta_path = next(self.debug_dir.glob('*.json'))
        out = StringIO()
        call_command('quickcount_replay', str(meta_path), stdout=out)
        text = out.getvalue()
        self.assertIn('replay barcodes', text)
