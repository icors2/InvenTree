"""Unit tests for placard order-ref selection and ORD header OCR fallback."""

from unittest.mock import patch

from django.test import SimpleTestCase

from plugin.builtin.barcodes.placard_order_header import (
    HeaderOcrPass,
    _tesseract_string,
    classify_ord_header_text,
    extract_ord_header_from_text,
    iter_global_header_ocr_pass_plan,
    iter_header_ocr_regions,
    ocr_order_header_fallback,
    parse_ord_header_token,
    resolve_collected_header_reads,
    select_best_order_ref,
    should_skip_order_header_ocr,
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
        damaged = 'A' + 'BORD0019140'  # codespell:ignore — synthetic OCR token
        order_ref, hint = parse_ord_header_token(damaged)
        self.assertIsNone(order_ref)
        self.assertEqual(hint, damaged)


class PlacardHeaderOcrSchedulingTests(SimpleTestCase):
    """Pass ordering, budgets, and skip rules for header OCR."""

    def test_global_pass_plan_interleaves_rotations_cheap_first(self):
        """Cheap PSM-6 passes alternate 90°/270° before upscale runs."""
        bbox = {'left': 40, 'top': 360, 'right': 560, 'bottom': 920}
        plan = list(
            iter_global_header_ocr_pass_plan(600, 1000, bbox, rotation_angles=(90, 270))
        )
        upright_count = sum(1 for p in plan if p.rotation is None)
        self.assertEqual(upright_count, 3)

        rot_start = next(i for i, p in enumerate(plan) if p.rotation is not None)
        cheap_rot = [
            HeaderOcrPass(90, 'top_sixty', 6, False),
            HeaderOcrPass(270, 'top_sixty', 6, False),
            HeaderOcrPass(90, 'full_frame', 6, False),
            HeaderOcrPass(270, 'full_frame', 6, False),
        ]
        self.assertEqual(plan[rot_start : rot_start + 4], cheap_rot)

        expensive_start = rot_start + 8
        self.assertTrue(plan[expensive_start].upscale)

    def test_vertical_bbox_prefers_270_before_90_in_plan(self):
        """Vertical part barcode runs 270° before 90° for the same region."""
        bbox = {'left': 180, 'top': 420, 'right': 250, 'bottom': 920}
        from plugin.builtin.barcodes.placard_order_header import _rotation_angles

        angles = _rotation_angles(bbox)
        self.assertEqual(angles, (270, 90))
        plan = list(
            iter_global_header_ocr_pass_plan(1000, 600, bbox, rotation_angles=angles)
        )
        first_rot = next(p for p in plan if p.rotation is not None)
        self.assertEqual(first_rot.rotation, 270)

    @patch('plugin.builtin.barcodes.placard_tesseract.image_to_string', return_value='')
    @patch('plugin.builtin.barcodes.placard_order_header._prepare_ocr_image')
    def test_tesseract_passes_remaining_budget_as_timeout(
        self, _mock_prep, mock_image_to_string
    ):
        """Pytesseract subprocess timeout must cap wall time (no thread pool wait)."""
        from PIL import Image

        _mock_prep.return_value = Image.new('1', (10, 10), 255)
        _tesseract_string(Image.new('RGB', (10, 10)), timeout_sec=0.87, psm=6)
        mock_image_to_string.assert_called_once()
        self.assertLessEqual(mock_image_to_string.call_args.kwargs['timeout'], 0.87)

    def test_small_image_skips_header_ocr(self):
        """Crop-retry-sized frames do not run header OCR."""
        from PIL import Image

        img = Image.new('RGB', (400, 800), 'white')
        self.assertTrue(should_skip_order_header_ocr(img, expect='order'))
        with patch(
            'plugin.builtin.barcodes.placard_order_header._tesseract_string'
        ) as mock_ocr:
            payload = ocr_order_header_fallback(img, expect='order')
        mock_ocr.assert_not_called()
        self.assertFalse(payload.get('order_header_ocr_used'))

    def test_expect_part_skips_header_ocr(self):
        """Part-only placard reads must not invoke header MO OCR."""
        from PIL import Image

        img = Image.new('RGB', (800, 1200), 'white')
        with patch(
            'plugin.builtin.barcodes.placard_order_header._tesseract_string'
        ) as mock_ocr:
            ocr_order_header_fallback(img, expect='part')
        mock_ocr.assert_not_called()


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
        damaged = 'A' + 'BORD0019140'  # codespell:ignore — synthetic OCR token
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

    def test_header_ocr_skipped_on_crop_retry(self):
        """Tiny barcode crop retries must not spend time on header OCR."""
        self._mock_image_loader()
        with (
            patch(
                'plugin.builtin.barcodes.placard_read._decode_with_zxing',
                return_value=[],
            ),
            patch(
                'plugin.builtin.barcodes.placard_order_header._tesseract_string'
            ) as mock_ocr,
            patch(
                'plugin.builtin.barcodes.placard_read._ocr_qty_bytes',
                return_value=(None, ''),
            ),
        ):
            payload = read_placard_still(
                b'\xff\xd8\xff' + b'0' * 200, user=None, expect='order', crop_retry=True
            )
        mock_ocr.assert_not_called()
        self.assertNotIn('order_header_ocr_used', payload)
