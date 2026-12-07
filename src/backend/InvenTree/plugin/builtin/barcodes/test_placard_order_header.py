"""Unit tests for placard order-ref selection and ORD header OCR fallback."""

from unittest.mock import patch

from django.test import SimpleTestCase

from plugin.builtin.barcodes.placard_order_header import (
    classify_ord_header_text,
    extract_ord_header_from_text,
    iter_header_ocr_regions,
    ocr_order_header_fallback,
    parse_ord_header_token,
    resolve_collected_header_reads,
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

    def test_extra_digit_token_rejected_not_truncated(self):
        """Eight OCR digit characters must not map to a truncated order ref."""
        order_ref, hint = parse_ord_header_token('FABORDO0018922')
        self.assertIsNone(order_ref)
        self.assertIsNone(hint)

    def test_six_digit_run_rejected(self):
        """Six-digit runs after ORD do not produce order refs or hints."""
        order_ref, hint = parse_ord_header_token('FABORD001234')
        self.assertIsNone(order_ref)
        self.assertIsNone(hint)

    def test_eight_digit_run_rejected(self):
        """Eight-digit runs after ORD are ignored."""
        order_ref, hint = parse_ord_header_token('FABORD00123456')
        self.assertIsNone(order_ref)
        self.assertIsNone(hint)

    def test_conflicting_valid_tokens_return_hint(self):
        """Two agreeing-length FABORD reads become a hint, not auto-fill."""
        classified = classify_ord_header_text('FABORD0012345 FABORD0056789')
        self.assertIsNone(classified.order_ref)
        self.assertEqual(classified.hint, 'FAB0012345')

        resolved_ref, resolved_hint = resolve_collected_header_reads(
            {'FAB0012345', 'FAB0056789'}, []
        )
        self.assertIsNone(resolved_ref)
        self.assertEqual(resolved_hint, 'FAB0012345')

    def test_damaged_prefix_maps_to_hint_only(self):
        """OCR-damaged prefixes (leading F dropped) are hints, not FAB fill."""
        damaged = 'A' + 'BORD0019140'  # noqa: codespell — synthetic OCR token
        order_ref, hint = parse_ord_header_token(damaged)
        self.assertIsNone(order_ref)
        self.assertEqual(hint, damaged)


class PlacardHeaderCropLayoutTests(SimpleTestCase):
    """Synthetic placard layout: header above part barcode, QTY below."""

    def _synthetic_placard(self, *, rotate: bool = False):
        from PIL import Image, ImageDraw

        img = Image.new('RGB', (600, 1000), 'white')
        draw = ImageDraw.Draw(img)
        draw.text((40, 60), 'SYNTH-PART-TITLE-99', fill='black')
        draw.text((40, 220), 'FABORD0012345', fill='black')
        draw.rectangle([40, 360, 560, 430], outline='black', width=4)
        draw.text((40, 500), 'Qty: 3 OF: 8 NEXT OP:', fill='black')
        bbox = {'left': 40, 'top': 360, 'right': 560, 'bottom': 430}
        barcodes = [{'text': 'SYNTH-PART-TITLE-99', 'bbox': bbox, 'format': 'Code128'}]
        if rotate:
            img = img.rotate(90, expand=True)
            barcodes[0]['bbox'] = {'left': 180, 'top': 420, 'right': 250, 'bottom': 920}
        return img, barcodes

    def test_header_crop_region_is_above_part_barcode(self):
        """Primary OCR band ends before the part barcode (not on the QTY line)."""
        _img, barcodes = self._synthetic_placard()
        bbox = barcodes[0]['bbox']
        above = next(
            region
            for region in iter_header_ocr_regions(600, 1000, bbox)
            if region[0] == 'above_part_barcode'
        )
        self.assertLess(above[1][3], bbox['top'])
        self.assertGreater(above[1][3], 200)

    @patch('plugin.builtin.barcodes.placard_order_header._tesseract_string')
    def test_synthetic_placard_finds_fabord_above_barcode(self, mock_ocr):
        """OCR on the above-barcode region yields FABORD, not the QTY line."""
        img, barcodes = self._synthetic_placard()

        def fake_ocr(crop_img, timeout_sec=3.0, psm=None, upscale=False):
            _w, h = crop_img.size
            if h <= 360:
                return 'SYNTH-PART-TITLE\nFABORD0012345'
            return 'Qty: 3 OF: 8 NEXT OP:'

        mock_ocr.side_effect = fake_ocr
        payload = ocr_order_header_fallback(img, barcodes=barcodes)
        self.assertEqual(payload.get('order_ref'), 'FAB0012345')
        self.assertEqual(payload.get('order_ref_source'), 'text')
        self.assertIn('FABORD0012345', payload.get('order_header_ocr_text', ''))
        self.assertNotIn('Qty', payload.get('order_header_ocr_text', ''))

    @patch('plugin.builtin.barcodes.placard_order_header._tesseract_string')
    def test_rotated_vertical_barcode_tries_extra_rotation(self, mock_ocr):
        """Vertical part barcode bbox triggers a rotated OCR pass."""
        img, barcodes = self._synthetic_placard(rotate=True)

        def fake_ocr(crop_img, timeout_sec=3.0, psm=None, upscale=False):
            if mock_ocr.call_count >= 4:
                return 'FABORD0099887'
            return ''

        mock_ocr.side_effect = fake_ocr
        payload = ocr_order_header_fallback(img, barcodes=barcodes)
        self.assertEqual(payload.get('order_ref'), 'FAB0099887')
        self.assertGreaterEqual(mock_ocr.call_count, 4)

    @patch('plugin.builtin.barcodes.placard_order_header._tesseract_string')
    def test_rotated_psm6_finds_damaged_prefix_as_hint(self, mock_ocr):
        """Sideways placard: PSM 6 on rotated crop yields damaged-prefix hint."""
        damaged = 'A' + 'BORD0019140'  # noqa: codespell — synthetic OCR token
        img, barcodes = self._synthetic_placard(rotate=True)

        def fake_ocr(crop_img, timeout_sec=3.0, psm=None, upscale=False):
            if psm == 6:
                return damaged
            return ''

        mock_ocr.side_effect = fake_ocr
        payload = ocr_order_header_fallback(img, barcodes=barcodes)
        self.assertNotIn('order_ref', payload)
        self.assertEqual(payload.get('order_ref_text_hint'), damaged)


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
