"""Unit tests for placard order-ref selection and ORD header OCR fallback."""

from unittest.mock import patch

from django.test import SimpleTestCase

from plugin.builtin.barcodes.placard_order_header import (
    extract_ord_header_from_text,
    parse_ord_header_token,
    select_best_order_ref,
)
from plugin.builtin.barcodes.placard_read import read_placard_still
from plugin.builtin.barcodes.shop_floor_barcode import (
    DEFAULT_ORDER_REF_REGEX,
    matches_order_ref,
)


class PlacardOrderRefHelperTests(SimpleTestCase):
    """Synthetic order-ref matching and header parsing."""

    def test_six_digit_barcode_regex_accept(self):
        """Six-digit order segments match the widened default regex."""
        regex = DEFAULT_ORDER_REF_REGEX
        self.assertTrue(matches_order_ref('ABCD000123-012-0101', regex))
        self.assertTrue(matches_order_ref('ABCD000123-012-01', regex))

    def test_short_form_regex_accept(self):
        """Short PREFIX-digits-line form matches without a final op suffix."""
        regex = DEFAULT_ORDER_REF_REGEX
        self.assertTrue(matches_order_ref('ABC0001234-007', regex))
        self.assertTrue(matches_order_ref('ABC000123-007', regex))

    def test_select_best_order_ref_prefers_long_full_barcode(self):
        """When both short and full barcodes decode, keep the most complete ref."""
        short = 'ABC0001234-007'
        full = 'ABCD000123-012-0101'
        self.assertEqual(select_best_order_ref([short, full]), full)
        self.assertEqual(select_best_order_ref([full, short]), full)

    def test_parse_ord_header_normalizes_o_to_zero(self):
        """Letter O in the digit run maps to zero before building the order ref."""
        order_ref, hint = parse_ord_header_token('FABORDO012345')
        self.assertIsNone(hint)
        self.assertEqual(order_ref, 'FAB0012345')

    def test_fabord_mapping(self):
        """Configured FABORD prefix strips to FAB plus seven digits."""
        order_ref, hint = parse_ord_header_token('FABORD0012345')
        self.assertIsNone(hint)
        self.assertEqual(order_ref, 'FAB0012345')

    def test_unmapped_prefix_returns_hint_not_order_ref(self):
        """Unknown ORD prefixes become text hints, not auto-filled MO values."""
        order_ref, hint = parse_ord_header_token('ENGORD0012345')
        self.assertIsNone(order_ref)
        self.assertEqual(hint, 'ENGORD0012345')

        ref2, hint2, _ = extract_ord_header_from_text('Line ENGORD0099887 here')
        self.assertIsNone(ref2)
        self.assertEqual(hint2, 'ENGORD0099887')


class PlacardReadOrderHeaderFallbackTests(SimpleTestCase):
    """read_placard_still integration with mocked decoders."""

    def _mock_image_loader(self):
        patcher = patch('plugin.builtin.barcodes.placard_read._load_image')
        mock_load = patcher.start()
        self.addCleanup(patcher.stop)
        image = mock_load.return_value
        image.size = (800, 1200)
        image.convert.return_value = image
        image.crop.return_value = image
        image.save = lambda *args, **kwargs: None
        return mock_load

    def test_header_ocr_skipped_when_barcode_order_present(self):
        """Do not run header OCR when a barcode already matched an order ref."""
        self._mock_image_loader()
        with (
            patch(
                'plugin.builtin.barcodes.placard_read._decode_with_zxing',
                return_value=[{'text': 'ABCD000123-012-0101', 'format': 'Code128'}],
            ),
            patch(
                'plugin.builtin.barcodes.placard_read.ocr_order_header_fallback'
            ) as mock_header,
            patch(
                'plugin.builtin.barcodes.placard_read._ocr_qty_bytes',
                return_value=(None, ''),
            ),
        ):
            mock_header.return_value = {'order_header_ocr_used': False}
            payload = read_placard_still(
                b'\xff\xd8\xff' + b'0' * 200, user=None, expect='order'
            )

        self.assertEqual(payload.get('order_ref'), 'ABCD000123-012-0101')
        self.assertEqual(payload.get('order_ref_source'), 'barcode')
        mock_header.assert_not_called()

    def test_header_ocr_exception_does_not_break_read(self):
        """OCR failures are contained; barcode payload still returns."""
        self._mock_image_loader()
        with (
            patch(
                'plugin.builtin.barcodes.placard_read._decode_with_zxing',
                return_value=[],
            ),
            patch(
                'plugin.builtin.barcodes.placard_read.ocr_order_header_fallback',
                side_effect=RuntimeError('ocr broke'),
            ),
            patch(
                'plugin.builtin.barcodes.placard_read._ocr_qty_bytes',
                return_value=(None, ''),
            ),
        ):
            payload = read_placard_still(
                b'\xff\xd8\xff' + b'0' * 200, user=None, expect='order'
            )

        self.assertNotIn('order_ref', payload)
        self.assertIn('barcodes', payload)

    def test_header_ocr_used_when_no_barcode_order(self):
        """Header fallback fields propagate when OCR supplies a mapped ref."""
        self._mock_image_loader()
        with (
            patch(
                'plugin.builtin.barcodes.placard_read._decode_with_zxing',
                return_value=[],
            ),
            patch(
                'plugin.builtin.barcodes.placard_read.ocr_order_header_fallback',
                return_value={
                    'order_ref': 'FAB0099999',
                    'order_ref_source': 'text',
                    'order_header_ocr_used': True,
                    'order_header_ocr_text': 'FABORD0099999',
                },
            ),
            patch(
                'plugin.builtin.barcodes.placard_read._ocr_qty_bytes',
                return_value=(None, ''),
            ),
        ):
            payload = read_placard_still(
                b'\xff\xd8\xff' + b'0' * 200, user=None, expect='order'
            )

        self.assertEqual(payload.get('order_ref'), 'FAB0099999')
        self.assertEqual(payload.get('order_ref_source'), 'text')
        self.assertTrue(payload.get('order_header_ocr_used'))
