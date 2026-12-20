"""Unit tests for ShopFloorBarcodePlugin."""

import json
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import RequestFactory
from django.urls import reverse

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part
from plugin import registry
from plugin.builtin.barcodes.placard_ocr import extract_qty_from_ocr_text
from plugin.builtin.barcodes.placard_qr import parse_structured_placard_qr
from plugin.builtin.barcodes.placard_fields import placard_matched_part_payload
from plugin.builtin.barcodes.placard_read import read_placard_still
from plugin.builtin.barcodes.shop_floor_barcode import (
    DEFAULT_ORDER_REF_REGEX,
    ShopFloorBarcodePlacardOcrView,
    ShopFloorBarcodeReadPlacardView,
    match_part_by_ipn,
    matches_order_ref,
    resolve_stock_location_by_name,
)
from stock.models import StockLocation

PLUGIN_NAME = 'ShopFloorBarcodePlugin'
PLUGIN_SLUG = 'shopfloorbarcode'

_EXAMPLE_ORDER_REF = 'MO-000123-001'
_EXAMPLE_ORDER_REF_REGEX = r'^MO-\d{6}-\d{3}$'
_EXAMPLE_PLACARD_QR = (
    f'V:1|PN:EXAMPLE-1001-A|MO:{_EXAMPLE_ORDER_REF}|QTY:250|OF:3|OP:OP20|DUE:2026-12-31'
)


class PlacardQrParseTests(InvenTreeAPITestCase):
    """Structured placard QR parsing (no HTTP)."""

    def test_parse_with_version_and_extras(self):
        """All known fields round-trip; unknown fields are ignored."""
        text = (
            f'V:1|PN:EXAMPLE-1001-A|MO:{_EXAMPLE_ORDER_REF}|QTY:250|OF:3|OP:OP20|'
            'DUE:2026-12-31|EXTRA:ignored'
        )
        parsed = parse_structured_placard_qr(text, _EXAMPLE_ORDER_REF_REGEX)
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed.pn, 'EXAMPLE-1001-A')
        self.assertEqual(parsed.mo, _EXAMPLE_ORDER_REF)
        self.assertEqual(parsed.qty, 250)
        self.assertEqual(parsed.of_value, '3')
        self.assertEqual(parsed.op, 'OP20')
        self.assertEqual(parsed.due, '2026-12-31')
        self.assertEqual(parsed.version, '1')

    def test_parse_without_version(self):
        """Version field is optional."""
        parsed = parse_structured_placard_qr(
            f'PN:EXAMPLE-1001-A|MO:{_EXAMPLE_ORDER_REF}|QTY:250',
            _EXAMPLE_ORDER_REF_REGEX,
        )
        self.assertEqual(parsed.pn, 'EXAMPLE-1001-A')
        self.assertIsNone(parsed.version)

    def test_parse_partial_optional_fields(self):
        """MO and QTY may be omitted."""
        parsed = parse_structured_placard_qr('PN:EXAMPLE-1001-A|OP:OP20')
        self.assertEqual(parsed.pn, 'EXAMPLE-1001-A')
        self.assertIsNone(parsed.mo)
        self.assertIsNone(parsed.qty)
        self.assertEqual(parsed.op, 'OP20')

    def test_parse_rejects_malformed_segments(self):
        """Invalid payloads are not treated as placard QR codes."""
        self.assertIsNone(parse_structured_placard_qr('not-a-placard-qr'))
        self.assertIsNone(
            parse_structured_placard_qr(
                f'PN:|MO:{_EXAMPLE_ORDER_REF}', _EXAMPLE_ORDER_REF_REGEX
            )
        )
        self.assertIsNone(
            parse_structured_placard_qr(
                f'MO:{_EXAMPLE_ORDER_REF}', _EXAMPLE_ORDER_REF_REGEX
            )
        )

    def test_parse_preserves_explicit_mo_regardless_of_order_regex(self):
        """Structured QR trusts MO: labels; ORDER_REF_REGEX applies to 1D scans only."""
        parsed = parse_structured_placard_qr(
            'PN:EXAMPLE-1001-A|MO:MO000999999|QTY:12',
            DEFAULT_ORDER_REF_REGEX,
        )
        self.assertEqual(parsed.mo, 'MO000999999')
        self.assertEqual(parsed.qty, 12)

        hyphenated = parse_structured_placard_qr(
            f'PN:EXAMPLE-1001-A|MO:{_EXAMPLE_ORDER_REF}|QTY:1',
            DEFAULT_ORDER_REF_REGEX,
        )
        self.assertEqual(hyphenated.mo, _EXAMPLE_ORDER_REF)

        labeled_freeform = parse_structured_placard_qr(
            'PN:EXAMPLE-1001-A|MO:NOT-VALID|QTY:12',
            DEFAULT_ORDER_REF_REGEX,
        )
        self.assertEqual(labeled_freeform.mo, 'NOT-VALID')


class ShopFloorBarcodeHelperTests(InvenTreeAPITestCase):
    """Tests for pure helper functions (no API)."""

    def test_order_ref_regex(self):
        """Default order reference pattern matches expected placard formats."""
        regex = DEFAULT_ORDER_REF_REGEX

        self.assertTrue(matches_order_ref('FAB0018526-003-0102', regex))
        self.assertTrue(matches_order_ref('FAB0018526-003-01', regex))
        self.assertTrue(matches_order_ref('FIT0027362-002-0101', regex))
        self.assertTrue(matches_order_ref('FIT0027362-002-01', regex))
        self.assertTrue(matches_order_ref('ABCD000123-012-0101', regex))
        self.assertTrue(matches_order_ref('ABC0001234-007', regex))

        self.assertTrue(matches_order_ref('fab0018526-003-01', regex))
        self.assertFalse(matches_order_ref('ANX70LFT-P01', regex))
        self.assertFalse(matches_order_ref('', regex))
        # Helper trims whitespace (same as /api/barcode/ scan endpoint)
        self.assertTrue(matches_order_ref('  FAB0018526-003-01  ', regex))

    def test_invalid_regex(self):
        """Invalid regex does not raise and never matches."""
        self.assertFalse(matches_order_ref('FAB0018526-003-01', '[invalid'))

    def test_extract_qty_from_placard_text(self):
        """Parse QTY from synthetic placard OCR text; ignore OF and NEXT OP."""
        sample = """
FAKE-WGT-P01
ORD0099999
QTY:  4   OF:  4   NEXT OP: 800
FAB0099999-001-0101
"""
        self.assertEqual(extract_qty_from_ocr_text(sample), 4)

    def test_extract_qty_ocr_digit_confusion(self):
        """Common OCR character swaps in the QTY digit run."""
        self.assertEqual(extract_qty_from_ocr_text('QTY: O4 OF: 12'), 4)
        self.assertEqual(extract_qty_from_ocr_text('qty. l2 next'), 12)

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

    def test_structured_placard_qr_scan(self):
        """Structured placard QR fills part, order_ref, qty, and metadata."""
        part = Part.objects.create(
            name='Example placard part',
            description='QR placard test',
            IPN='EXAMPLE-1001-A',
        )
        plugin = registry.get_plugin(PLUGIN_SLUG)
        plugin.set_setting('ORDER_REF_REGEX', _EXAMPLE_ORDER_REF_REGEX)
        try:
            data = self.scan(_EXAMPLE_PLACARD_QR)
        finally:
            plugin.set_setting('ORDER_REF_REGEX', DEFAULT_ORDER_REF_REGEX)

        self.assertEqual(data['plugin'], PLUGIN_NAME)
        self.assertEqual(data['match_type'], 'placard_qr')
        self.assertTrue(data['placard_qr'])
        self.assertEqual(data['part']['pk'], part.pk)
        self.assertEqual(data['order_ref'], _EXAMPLE_ORDER_REF)
        self.assertEqual(data['qty'], 250)
        self.assertEqual(data['qr']['of'], '3')
        self.assertEqual(data['qr']['op'], 'OP20')
        self.assertEqual(data['qr']['due'], '2026-12-31')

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

        # Does not match custom order regex or pending-part IPN charset
        self.scan('badscan!', expected_code=400)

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

    def test_placard_ocr_qty_endpoint(self):
        """Authenticated POST returns parsed qty from mocked OCR."""
        factory = RequestFactory()
        fake_jpeg = SimpleUploadedFile(
            'frame.jpg', b'fake-image-bytes', content_type='image/jpeg'
        )

        with patch(
            'plugin.builtin.barcodes.shop_floor_barcode.ocr_placard_image_bytes',
            return_value=(4, 'QTY: 4 OF: 4'),
        ) as ocr_mock:
            request = factory.post(
                '/plugin/shopfloorbarcode/ocr-qty/',
                data={'image': fake_jpeg},
                format='multipart',
            )
            request.user = self.user
            response = ShopFloorBarcodePlacardOcrView.as_view()(request)

        self.assertEqual(response.status_code, 200)
        ocr_mock.assert_called_once()
        payload = json.loads(response.content)
        self.assertEqual(payload.get('qty'), 4)
        self.assertIn('raw_text', payload)

        fake_jpeg_2 = SimpleUploadedFile(
            'frame2.jpg', b'fake-image-bytes-2', content_type='image/jpeg'
        )
        with patch(
            'plugin.builtin.barcodes.shop_floor_barcode.ocr_placard_image_bytes',
            return_value=(None, ''),
        ):
            request = factory.post(
                '/plugin/shopfloorbarcode/ocr-qty/',
                data={'image': fake_jpeg_2},
                format='multipart',
            )
            request.user = self.user
            response = ShopFloorBarcodePlacardOcrView.as_view()(request)

        self.assertEqual(response.status_code, 200)
        self.assertNotIn('qty', json.loads(response.content))


def _synthetic_qr_jpeg(text: str) -> bytes:
    """Build a minimal JPEG with a single QR code (test data only)."""
    from io import BytesIO

    import qrcode
    from PIL import Image

    image = qrcode.make(text)
    if not isinstance(image, Image.Image):
        image = image.get_image()
    rgb = image.convert('RGB')
    out = BytesIO()
    rgb.save(out, format='JPEG', quality=90)
    return out.getvalue()


def _synthetic_code128_jpeg(text: str) -> bytes:
    """Build a minimal JPEG with a single Code128 barcode (test data only)."""
    from io import BytesIO

    import barcode
    from barcode.writer import ImageWriter
    from PIL import Image

    buf = BytesIO()
    barcode.get_barcode_class('code128')(text, writer=ImageWriter()).write(buf)
    buf.seek(0)
    image = Image.open(buf).convert('RGB')
    out = BytesIO()
    image.save(out, format='JPEG', quality=90)
    return out.getvalue()


class ShopFloorReadPlacardTests(InvenTreeAPITestCase):
    """Still-image placard decode via zxing-cpp (synthetic barcodes only)."""

    roles = ['part.view', 'stock.view', 'stock_location.view', 'stock.change']

    @classmethod
    def setUpTestData(cls):
        """Enable shop-floor plugin and create synthetic scan fixtures."""
        super().setUpTestData()
        registry.set_plugin_states({PLUGIN_SLUG: True, 'inventreebarcode': False})
        cls.part = Part.objects.create(
            name='Snap test part', description='Synthetic placard', IPN='SNAP-IPN-77'
        )
        cls.qr_part = Part.objects.create(
            name='Example placard part',
            description='Structured QR placard',
            IPN='EXAMPLE-1001-A',
        )
        cls.location = StockLocation.objects.create(name='SNAP-LOC-A1')

    def _assert_placard_part_display_fields(self, part_block, part):
        """read-placard must expose IPN and name for mobile display."""
        self.assertEqual(part_block['pk'], part.pk)
        self.assertEqual(part_block['IPN'], part.IPN)
        self.assertEqual(part_block['name'], part.name)
        self.assertEqual(part_block['full_name'], part.full_name)

    def test_placard_matched_part_payload_includes_display_fields(self):
        """Helper adds IPN/name alongside format_matched_response keys."""
        data = placard_matched_part_payload(self.part, self.user)
        self._assert_placard_part_display_fields(data, self.part)
        self.assertIn('api_url', data)
        self.assertEqual(data['description'], self.part.description)

    def test_read_placard_still_decodes_part_ipn(self):
        """zxing-cpp reads a synthetic Code128 IPN and routes to Part."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        jpeg = _synthetic_code128_jpeg('SNAP-IPN-77')
        payload = read_placard_still(jpeg, self.user)

        self.assertIn('barcodes', payload)
        texts = {entry['text'] for entry in payload['barcodes']}
        self.assertIn('SNAP-IPN-77', texts)
        self._assert_placard_part_display_fields(payload['part'], self.part)

    def test_read_placard_still_order_ref(self):
        """Synthetic order barcode matches configured regex (longest wins)."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        jpeg = _synthetic_code128_jpeg('FAB0099001-001-0101')
        payload = read_placard_still(jpeg, self.user)
        self.assertEqual(payload.get('order_ref'), 'FAB0099001-001-0101')

    def test_read_placard_still_location_name(self):
        """Location name barcode resolves to stocklocation."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        jpeg = _synthetic_code128_jpeg('SNAP-LOC-A1')
        payload = read_placard_still(jpeg, self.user)
        self.assertEqual(payload['stocklocation']['pk'], self.location.pk)

    def test_read_placard_still_fails_at_preview_stream_resolution(self):
        """Canvas snap at low preview resolution loses barcode decode (PR #12 regression)."""
        try:
            import zxingcpp  # noqa: F401
            from PIL import Image
        except ImportError:
            self.skipTest('zxing-cpp or Pillow not installed')

        from io import BytesIO

        import barcode
        from barcode.writer import ImageWriter

        W, H = 2400, 3200
        photo = Image.new('RGB', (W, H), (250, 250, 245))
        buf = BytesIO()
        barcode.get_barcode_class('code128')('SNAP-IPN-77', writer=ImageWriter()).write(
            buf
        )
        buf.seek(0)
        bc = Image.open(buf).convert('RGB')
        target_w = int(W * 0.42)
        bc = bc.resize(
            (target_w, int(bc.height * target_w / bc.width)), Image.Resampling.LANCZOS
        )
        photo.paste(bc, (W // 2 - bc.width // 2, H // 2 - bc.height // 2))

        full = BytesIO()
        photo.save(full, format='JPEG', quality=90)
        full_payload = read_placard_still(full.getvalue(), self.user)
        self._assert_placard_part_display_fields(full_payload['part'], self.part)

        preview_w, preview_h = 640, 853
        low = photo.resize((preview_w, preview_h), Image.Resampling.LANCZOS)
        low_buf = BytesIO()
        low.save(low_buf, format='JPEG', quality=85)
        low_bytes = low_buf.getvalue()
        low_payload = read_placard_still(low_bytes, self.user)
        self.assertFalse(
            low_payload.get('part'),
            msg=(
                '640px-wide canvas-equivalent upload should not decode a small '
                f'barcode on a large placard (bytes={len(low_bytes)})'
            ),
        )
        self.assertEqual(len(low_payload.get('barcodes', [])), 0)

    def test_read_placard_still_decodes_at_high_res_square(self):
        """High-res square still (~ImageCapture) decodes; same scene at preview width does not."""
        try:
            import zxingcpp  # noqa: F401
            from PIL import Image
        except ImportError:
            self.skipTest('zxing-cpp or Pillow not installed')

        from io import BytesIO

        import barcode
        from barcode.writer import ImageWriter

        W, H = 2400, 3200
        photo = Image.new('RGB', (W, H), (250, 250, 245))
        buf = BytesIO()
        barcode.get_barcode_class('code128')('SNAP-IPN-77', writer=ImageWriter()).write(
            buf
        )
        buf.seek(0)
        bc = Image.open(buf).convert('RGB')
        target_w = int(W * 0.42)
        bc = bc.resize(
            (target_w, int(bc.height * target_w / bc.width)), Image.Resampling.LANCZOS
        )
        photo.paste(bc, (W // 2 - bc.width // 2, H // 2 - bc.height // 2))

        hi = photo.resize((1920, 1920), Image.Resampling.LANCZOS)
        hi_buf = BytesIO()
        hi.save(hi_buf, format='JPEG', quality=95)
        hi_payload = read_placard_still(hi_buf.getvalue(), self.user)
        self._assert_placard_part_display_fields(hi_payload['part'], self.part)

        low = photo.resize((640, 853), Image.Resampling.LANCZOS)
        low_buf = BytesIO()
        low.save(low_buf, format='JPEG', quality=95)
        low_payload = read_placard_still(low_buf.getvalue(), self.user)
        self.assertFalse(low_payload.get('part'))

    def test_read_placard_still_decodes_large_android_square_upload(self):
        """3060px square upload is downscaled server-side and still decodes."""
        try:
            import zxingcpp  # noqa: F401
            from PIL import Image
        except ImportError:
            self.skipTest('zxing-cpp or Pillow not installed')

        from io import BytesIO

        import barcode
        from barcode.writer import ImageWriter

        W, H = 3060, 3060
        photo = Image.new('RGB', (W, H), (250, 250, 245))
        buf = BytesIO()
        barcode.get_barcode_class('code128')('SNAP-IPN-77', writer=ImageWriter()).write(
            buf
        )
        buf.seek(0)
        bc = Image.open(buf).convert('RGB')
        target_w = int(W * 0.42)
        bc = bc.resize(
            (target_w, int(bc.height * target_w / bc.width)), Image.Resampling.LANCZOS
        )
        photo.paste(bc, (W // 2 - bc.width // 2, H // 2 - bc.height // 2))
        hi_buf = BytesIO()
        photo.save(hi_buf, format='JPEG', quality=92)
        payload = read_placard_still(hi_buf.getvalue(), self.user)
        self._assert_placard_part_display_fields(payload['part'], self.part)

    def test_read_placard_still_decodes_after_downscale(self):
        """Server still decodes a large synthetic barcode when shrunk to 1920 edge."""
        try:
            import zxingcpp  # noqa: F401
            from PIL import Image
        except ImportError:
            self.skipTest('zxing-cpp or Pillow not installed')

        from io import BytesIO

        jpeg = _synthetic_code128_jpeg('SNAP-IPN-77')
        image = Image.open(BytesIO(jpeg)).convert('RGB')
        longest = max(image.size)
        max_edge = 1920
        if longest > max_edge:
            scale = max_edge / longest
            image = image.resize(
                (int(image.width * scale), int(image.height * scale)),
                Image.Resampling.LANCZOS,
            )
        buf = BytesIO()
        image.save(buf, format='JPEG', quality=85)
        payload = read_placard_still(buf.getvalue(), self.user)
        self._assert_placard_part_display_fields(payload['part'], self.part)

    def test_read_placard_structured_qr_skips_ocr(self):
        """Valid structured QR populates fields without running Tesseract OCR."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        jpeg = _synthetic_qr_jpeg(_EXAMPLE_PLACARD_QR)
        with patch(
            'plugin.builtin.barcodes.placard_read._ocr_qty_bytes',
            return_value=(999, 'QTY: 999'),
        ) as ocr_mock:
            payload = read_placard_still(
                jpeg,
                self.user,
                order_regex=_EXAMPLE_ORDER_REF_REGEX,
            )

        ocr_mock.assert_not_called()
        self.assertTrue(payload.get('placard_qr'))
        self._assert_placard_part_display_fields(payload['part'], self.qr_part)
        self.assertEqual(payload.get('order_ref'), _EXAMPLE_ORDER_REF)
        self.assertEqual(payload.get('qty'), 250)
        self.assertEqual(payload['qr']['op'], 'OP20')

    def test_read_placard_non_placard_qr_runs_ocr(self):
        """Generic QR URLs fall back to barcode routing and OCR."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        jpeg = _synthetic_qr_jpeg('https://example.com/inventree')
        with patch(
            'plugin.builtin.barcodes.placard_read._ocr_qty_bytes',
            return_value=(7, 'QTY: 7'),
        ) as ocr_mock:
            payload = read_placard_still(jpeg, self.user)

        ocr_mock.assert_called_once()
        self.assertNotIn('placard_qr', payload)
        self.assertEqual(payload.get('qty'), 7)

    def test_read_placard_http_endpoint(self):
        """POST /read-placard/ returns JSON without persisting uploads."""
        try:
            import zxingcpp  # noqa: F401
        except ImportError:
            self.skipTest('zxing-cpp not installed')

        factory = RequestFactory()
        jpeg = _synthetic_code128_jpeg('SNAP-IPN-77')
        upload = SimpleUploadedFile('snap.jpg', jpeg, content_type='image/jpeg')
        request = factory.post(
            '/plugin/shopfloorbarcode/read-placard/',
            data={'image': upload, 'expect': 'part'},
            format='multipart',
        )
        request.user = self.user
        response = ShopFloorBarcodeReadPlacardView.as_view()(request)
        self.assertEqual(response.status_code, 200)
        payload = json.loads(response.content)
        self._assert_placard_part_display_fields(payload['part'], self.part)
