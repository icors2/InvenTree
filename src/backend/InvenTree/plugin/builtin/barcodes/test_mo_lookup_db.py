"""Unit tests for read-only MO SQLite lookup."""

import os
import sqlite3
import tempfile
from pathlib import Path
from unittest.mock import patch

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part
from plugin.builtin.barcodes.mo_lookup_db import (
    ENV_MO_LOOKUP_DB_PATH,
    enrich_placard_payload_with_mo_lookup,
    enrich_scan_payload_with_mo_lookup,
    lookup_mo_in_db,
    resolve_mo_lookup_db_path,
)
from plugin.builtin.barcodes.placard_read import read_placard_still
from plugin.builtin.barcodes.shop_floor_barcode import ShopFloorBarcodePlugin
from plugin.builtin.barcodes.test_shop_floor_barcode import _synthetic_code128_jpeg

_EXAMPLE_MO_REGEX = 'FAB0099001-001-0101'
_EXAMPLE_MO_ALT = 'MO000999999'
_EXAMPLE_IPN = 'EXAMPLE-1001-A'


def _create_mo_sqlite(
    path: Path,
    *,
    table: str = 'fab_mos_by_so',
    mo_col: str = 'Manufacture Order',
    mo: str = _EXAMPLE_MO_REGEX,
    item: str = _EXAMPLE_IPN,
    qty: int = 42,
) -> None:
    conn = sqlite3.connect(path)
    try:
        conn.execute(
            f'CREATE TABLE "{table}" ('
            f'"{mo_col}" TEXT, "Item Number" TEXT, "End QTY" INTEGER)'
        )
        conn.execute(f'INSERT INTO "{table}" VALUES (?, ?, ?)', (mo, item, qty))
    finally:
        conn.commit()
        conn.close()


class MoLookupDbTests(InvenTreeAPITestCase):
    """Tests for mo_lookup_db helpers."""

    def test_unconfigured_path_returns_none(self):
        """Empty plugin setting disables lookup."""
        plugin = ShopFloorBarcodePlugin()
        plugin.set_setting('MO_LOOKUP_DB_PATH', '')
        self.assertIsNone(resolve_mo_lookup_db_path(plugin))
        self.assertIsNone(resolve_mo_lookup_db_path(None))

    def test_env_overrides_plugin_setting(self):
        """INVENTREE_MO_LOOKUP_DB_PATH overrides MO_LOOKUP_DB_PATH."""
        plugin = ShopFloorBarcodePlugin()
        with tempfile.TemporaryDirectory() as tmp:
            env_path = os.path.join(tmp, 'from-env.db')
            Path(env_path).write_bytes(b'')
            os.environ[ENV_MO_LOOKUP_DB_PATH] = env_path
            try:
                plugin.set_setting('MO_LOOKUP_DB_PATH', '/should-not-use')
                self.assertEqual(resolve_mo_lookup_db_path(plugin), env_path)
            finally:
                os.environ.pop(ENV_MO_LOOKUP_DB_PATH, None)

    def test_lookup_priority_across_tables(self):
        """Earlier tables win when the same MO appears in multiple tables."""
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            conn = sqlite3.connect(path)
            conn.execute(
                'CREATE TABLE fab_mos_by_so ('
                '"Manufacture Order" TEXT, "Item Number" TEXT, "End QTY" INTEGER)'
            )
            conn.execute(
                'INSERT INTO fab_mos_by_so VALUES (?, ?, ?)',
                (_EXAMPLE_MO_REGEX, 'FIRST-ITEM', 1),
            )
            conn.execute(
                'CREATE TABLE routing ('
                '"Manufacture Order" TEXT, "Item Number" TEXT, "End QTY" INTEGER)'
            )
            conn.execute(
                'INSERT INTO routing VALUES (?, ?, ?)',
                (_EXAMPLE_MO_REGEX, 'SECOND-ITEM', 2),
            )
            conn.commit()
            conn.close()

            hit = lookup_mo_in_db(_EXAMPLE_MO_REGEX, str(path))
            self.assertIsNotNone(hit)
            assert hit is not None
            self.assertEqual(hit['item_number'], 'FIRST-ITEM')
            self.assertEqual(hit['end_qty'], 1)
        finally:
            path.unlink(missing_ok=True)

    def test_exact_match_no_suffix_strip(self):
        """Lookup requires exact MO match (normalized trim/upper only)."""
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path)
            self.assertIsNotNone(lookup_mo_in_db(_EXAMPLE_MO_REGEX, str(path)))
            self.assertIsNone(lookup_mo_in_db(f'{_EXAMPLE_MO_REGEX}-EXTRA', str(path)))
        finally:
            path.unlink(missing_ok=True)

    def test_open_mos_manufacturing_order_column(self):
        """open_mos uses Manufacturing Order column name."""
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(
                path, table='open_mos', mo_col='Manufacturing Order', mo=_EXAMPLE_MO_ALT
            )
            hit = lookup_mo_in_db(_EXAMPLE_MO_ALT, str(path))
            self.assertIsNotNone(hit)
            assert hit is not None
            self.assertEqual(hit['item_number'], _EXAMPLE_IPN)
        finally:
            path.unlink(missing_ok=True)

    def test_missing_db_file_silent(self):
        """Missing DB path returns None without raising."""
        self.assertIsNone(
            lookup_mo_in_db(_EXAMPLE_MO_REGEX, '/tmp/nonexistent-mo-db.db')
        )

    def test_corrupt_db_silent(self):
        """Unreadable DB bytes do not raise."""
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
            path.write_bytes(b'not-a-sqlite-file')
        try:
            self.assertIsNone(lookup_mo_in_db(_EXAMPLE_MO_REGEX, str(path)))
        finally:
            path.unlink(missing_ok=True)

    def test_miss_returns_none(self):
        """Unknown MO in a valid DB returns None."""
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path)
            self.assertIsNone(lookup_mo_in_db('MO-999999-999', str(path)))
        finally:
            path.unlink(missing_ok=True)


class MoLookupScanIntegrationTests(InvenTreeAPITestCase):
    """ShopFloorBarcodePlugin.scan with MO SQLite lookup."""

    roles = ['part.view']

    @classmethod
    def setUpTestData(cls):
        """Part used when MO SQLite rows reference a known IPN."""
        super().setUpTestData()
        cls.mo_part = Part.objects.create(
            name='MO lookup part', description='SQLite autofill test', IPN=_EXAMPLE_IPN
        )

    def _plugin_with_db(self, path: Path) -> ShopFloorBarcodePlugin:
        plugin = ShopFloorBarcodePlugin()
        plugin.set_setting('MO_LOOKUP_DB_PATH', str(path))
        return plugin

    def test_order_ref_scan_enriches_part_and_qty(self):
        """Scanning a regex MO enriches part and quantity from SQLite."""
        plugin = ShopFloorBarcodePlugin()
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path)
            plugin = self._plugin_with_db(path)
            data = plugin.scan(_EXAMPLE_MO_REGEX, self.user)
            self.assertIsNotNone(data)
            assert data is not None
            self.assertEqual(data['order_ref'], _EXAMPLE_MO_REGEX)
            self.assertEqual(data['part']['pk'], self.mo_part.pk)
            self.assertEqual(data['qty'], 42)
            self.assertNotIn('unmatched_part_ipn', data)
        finally:
            path.unlink(missing_ok=True)

    def test_order_ref_miss_silent_no_unmatched(self):
        """Regex MO with configured DB but no matching row stays a plain order_ref."""
        plugin = ShopFloorBarcodePlugin()
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path, mo=_EXAMPLE_MO_ALT)
            plugin = self._plugin_with_db(path)
            payload: dict = {'order_ref': _EXAMPLE_MO_REGEX}
            enrich_scan_payload_with_mo_lookup(
                payload, _EXAMPLE_MO_REGEX, self.user, plugin
            )
            self.assertEqual(payload['order_ref'], _EXAMPLE_MO_REGEX)
            self.assertNotIn('part', payload)
            self.assertNotIn('qty', payload)
            self.assertNotIn('unmatched_part_ipn', payload)
        finally:
            path.unlink(missing_ok=True)

    def test_non_regex_mo_hit(self):
        """Non-regex MO values can match alternate SQLite table layouts."""
        plugin = ShopFloorBarcodePlugin()
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(
                path, table='open_mos', mo_col='Manufacturing Order', mo=_EXAMPLE_MO_ALT
            )
            plugin = self._plugin_with_db(path)
            data = plugin.scan(_EXAMPLE_MO_ALT, self.user)
            self.assertIsNotNone(data)
            assert data is not None
            self.assertEqual(data['order_ref'], _EXAMPLE_MO_ALT)
            self.assertEqual(data['match_type'], 'order_ref')
            self.assertEqual(data['part']['pk'], self.mo_part.pk)
        finally:
            path.unlink(missing_ok=True)

    def test_item_missing_in_inventree_silent(self):
        """MO row with unknown IPN does not surface unmatched_part_ipn."""
        plugin = ShopFloorBarcodePlugin()
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path, item='UNKNOWN-IPN-999')
            plugin = self._plugin_with_db(path)
            data = plugin.scan(_EXAMPLE_MO_REGEX, self.user)
            self.assertIsNotNone(data)
            assert data is not None
            self.assertEqual(data['order_ref'], _EXAMPLE_MO_REGEX)
            self.assertNotIn('part', data)
            self.assertNotIn('unmatched_part_ipn', data)
        finally:
            path.unlink(missing_ok=True)

    def test_enrich_scan_unit(self):
        """enrich_scan_payload_with_mo_lookup sets qty without a part match."""
        plugin = ShopFloorBarcodePlugin()
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path, item='UNKNOWN-IPN-999')
            plugin = self._plugin_with_db(path)
            payload: dict = {'order_ref': _EXAMPLE_MO_REGEX}
            enrich_scan_payload_with_mo_lookup(
                payload, _EXAMPLE_MO_REGEX, self.user, plugin
            )
            self.assertNotIn('part', payload)
            self.assertEqual(payload.get('qty'), 42)
        finally:
            path.unlink(missing_ok=True)


class MoLookupPlacardReadTests(InvenTreeAPITestCase):
    """read_placard_still MO DB autofill."""

    roles = ['part.view', 'stock.view']

    @classmethod
    def setUpTestData(cls):
        """Part referenced from MO SQLite during placard read tests."""
        super().setUpTestData()
        cls.part = Part.objects.create(
            name='Placard MO part', description='Placard SQLite test', IPN=_EXAMPLE_IPN
        )

    def test_read_placard_still_mo_autofill_part_and_qty(self):
        """Still placard read fills part and qty when MO barcode hits SQLite."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path)
            plugin = ShopFloorBarcodePlugin()
            plugin.set_setting('MO_LOOKUP_DB_PATH', str(path))
            with patch(
                'plugin.builtin.barcodes.placard_read.registry.get_plugin',
                return_value=plugin,
            ):
                jpeg = _synthetic_code128_jpeg(_EXAMPLE_MO_REGEX)
                payload = read_placard_still(jpeg, self.user)
            self.assertEqual(payload.get('order_ref'), _EXAMPLE_MO_REGEX)
            self.assertEqual(payload['part']['pk'], self.part.pk)
            self.assertEqual(payload.get('qty'), 42)
            self.assertNotIn('unmatched_part_ipn', payload)
        finally:
            path.unlink(missing_ok=True)

    def test_placard_mo_db_miss_silent(self):
        """Placard MO with no SQLite row does not add unmatched_part_ipn."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path)
            plugin = ShopFloorBarcodePlugin()
            plugin.set_setting('MO_LOOKUP_DB_PATH', str(path))
            with patch(
                'plugin.builtin.barcodes.placard_read.registry.get_plugin',
                return_value=plugin,
            ):
                jpeg = _synthetic_code128_jpeg('FAB0099001-001-0101')
                payload = read_placard_still(jpeg, self.user)
            self.assertEqual(payload.get('order_ref'), 'FAB0099001-001-0101')
            self.assertNotIn('unmatched_part_ipn', payload)
        finally:
            path.unlink(missing_ok=True)

    def test_placard_enrich_respects_existing_qty(self):
        """MO enrich does not overwrite qty already parsed from the placard."""
        with tempfile.NamedTemporaryFile(suffix='.db', delete=False) as tmp:
            path = Path(tmp.name)
        try:
            _create_mo_sqlite(path, qty=99)
            plugin = ShopFloorBarcodePlugin()
            plugin.set_setting('MO_LOOKUP_DB_PATH', str(path))
            payload = {'order_ref': _EXAMPLE_MO_REGEX, 'qty': 5}
            enrich_placard_payload_with_mo_lookup(
                payload, self.user, plugin, expect='placard'
            )
            self.assertEqual(payload['qty'], 5)
        finally:
            path.unlink(missing_ok=True)
