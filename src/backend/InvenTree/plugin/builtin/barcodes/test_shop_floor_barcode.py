"""Unit tests for ShopFloorBarcodePlugin."""

from django.urls import reverse

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part
from plugin import registry
from plugin.builtin.barcodes.shop_floor_barcode import (
    DEFAULT_ORDER_REF_REGEX,
    match_part_by_ipn,
    matches_order_ref,
    resolve_stock_location_by_name,
)
from stock.models import StockLocation

PLUGIN_NAME = 'ShopFloorBarcodePlugin'
PLUGIN_SLUG = 'shopfloorbarcode'


class ShopFloorBarcodeHelperTests(InvenTreeAPITestCase):
    """Tests for pure helper functions (no API)."""

    def test_order_ref_regex(self):
        """Default order reference pattern matches expected placard formats."""
        regex = DEFAULT_ORDER_REF_REGEX

        self.assertTrue(matches_order_ref('FAB0018526-003-0102', regex))
        self.assertTrue(matches_order_ref('FAB0018526-003-01', regex))
        self.assertTrue(matches_order_ref('FIT0027362-002-0101', regex))
        self.assertTrue(matches_order_ref('FIT0027362-002-01', regex))

        self.assertTrue(matches_order_ref('fab0018526-003-01', regex))
        self.assertFalse(matches_order_ref('ANX70LFT-P01', regex))
        self.assertFalse(matches_order_ref('', regex))
        # Helper trims whitespace (same as /api/barcode/ scan endpoint)
        self.assertTrue(matches_order_ref('  FAB0018526-003-01  ', regex))

    def test_invalid_regex(self):
        """Invalid regex does not raise and never matches."""
        self.assertFalse(matches_order_ref('FAB0018526-003-01', '[invalid'))

    def test_location_name_helpers(self):
        """Location name resolution is case-insensitive when unique."""
        loc = StockLocation.objects.create(name='QC-Unique-Rack')
        matched, err = resolve_stock_location_by_name('  qc-unique-rack ')
        self.assertIsNone(err)
        self.assertEqual(matched.pk, loc.pk)

        StockLocation.objects.create(name='Dup-Loc')
        StockLocation.objects.create(name='dup-loc')
        _matched, err = resolve_stock_location_by_name('DUP-LOC')
        self.assertIsNotNone(err)


class ShopFloorBarcodePluginTests(InvenTreeAPITestCase):
    """Tests for part IPN and order reference barcode scanning."""

    SCAN_URL = reverse('api-barcode-scan')

    roles = ['part.view', 'stock.view', 'stock_location.view', 'stock.change']

    @classmethod
    def setUpTestData(cls):
        """Create parts and enable only this barcode plugin for scans."""
        super().setUpTestData()

        registry.set_plugin_states({
            PLUGIN_SLUG: True,
            'inventreebarcode': True,
            'manufacturerbarcode': False,
            'digikeyplugin': False,
            'mouserplugin': False,
            'lcscplugin': False,
            'tmeplugin': False,
        })

        cls.part_exact = Part.objects.create(
            name='Widget Alpha', description='Cycle count test part', IPN='ITEM-IPN-001'
        )
        cls.part_other_case = Part.objects.create(
            name='Widget Beta', description='Alternate case IPN', IPN='item-ipn-001'
        )
        cls.part_unique = Part.objects.create(
            name='Widget Solo', description='Single IPN case test', IPN='ZZ-TEST-99'
        )

        cls.location_rack = StockLocation.objects.create(name='Rack-a100')
        cls.location_wld = StockLocation.objects.create(name='WLD-F008')

    def scan(self, barcode: str, expected_code: int = 200):
        """POST a barcode to the scan endpoint."""
        return self.post(
            self.SCAN_URL, data={'barcode': barcode}, expected_code=expected_code
        ).data

    def test_ipn_match_case_insensitive(self):
        """Scanned IPN matches Part (trimmed, case-insensitive)."""
        data = self.scan('  zz-test-99  ')
        self.assertEqual(data['plugin'], PLUGIN_NAME)
        self.assertEqual(data['part']['pk'], self.part_unique.pk)

    def test_ipn_prefers_exact_case(self):
        """When multiple parts share IPN ignoring case, exact case wins."""
        match = match_part_by_ipn('ITEM-IPN-001')
        self.assertEqual(match.pk, self.part_exact.pk)

        match_lower = match_part_by_ipn('item-ipn-001')
        self.assertEqual(match_lower.pk, self.part_other_case.pk)

    def test_location_name_scan_response(self):
        """Plain location name barcode returns stocklocation payload."""
        data = self.scan('rack-A100')
        self.assertEqual(data['plugin'], PLUGIN_NAME)
        self.assertEqual(data['stocklocation']['pk'], self.location_rack.pk)

        data = self.scan('wld-f008')
        self.assertEqual(data['stocklocation']['pk'], self.location_wld.pk)

    def test_order_ref_scan_response(self):
        """Order placard barcode returns order_ref payload (not a model match)."""
        barcode = 'FAB0018526-003-0102'
        data = self.scan(barcode)

        self.assertEqual(data['plugin'], PLUGIN_NAME)
        self.assertEqual(data['order_ref'], barcode)

    def test_order_ref_scan_case_insensitive(self):
        """Order barcode matching ignores case and Code 39 asterisks."""
        barcode = '*fit0027362-002-0101*'
        data = self.scan(barcode)
        self.assertEqual(data['order_ref'], 'FIT0027362-002-0101')
        self.assertEqual(data['match_type'], 'order_ref')
        self.assertNotIn('part', data)

    def test_custom_order_regex_setting(self):
        """Plugin setting overrides the default order regex."""
        plugin = registry.get_plugin(PLUGIN_SLUG)
        plugin.set_setting('ORDER_REF_REGEX', r'^ORD-\d+$')

        data = self.scan('ORD-42')
        self.assertEqual(data['order_ref'], 'ORD-42')

        self.scan('FAB0018526-003-01', expected_code=400)

        plugin.set_setting('ORDER_REF_REGEX', DEFAULT_ORDER_REF_REGEX)

    def test_stock_metadata_order_ref(self):
        """StockItem metadata API accepts order_ref with stock.change role."""
        from stock.models import StockItem

        item = StockItem.objects.create(part=self.part_exact, quantity=5)
        url = f'/api/stock/{item.pk}/metadata/'
        order_ref = 'FIT0027362-002-0101'

        data = {'metadata': {'order_ref': order_ref}}
        rsp = self.patch(url, data, expected_code=301)
        self.patch(rsp.url, data, expected_code=200)

        item.refresh_from_db()
        self.assertEqual(item.get_metadata('order_ref'), order_ref)
