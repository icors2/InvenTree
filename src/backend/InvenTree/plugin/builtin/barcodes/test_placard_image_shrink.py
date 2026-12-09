"""Tests for server-side placard upload downscaling before decode/OCR."""

from io import BytesIO

from django.test import SimpleTestCase

from plugin.builtin.barcodes.placard_read import (
    PLACARD_MAX_EDGE_PX,
    _apply_normalized_crop,
    _shrink_to_max_edge,
    read_placard_still,
    shrink_placard_upload_bytes,
)


class PlacardShrinkHelperTests(SimpleTestCase):
    """Unit tests for _shrink_to_max_edge and shrink_placard_upload_bytes."""

    def test_shrink_over_max_edge_square(self):
        """3060 square uploads map to 1920 on the longest side."""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed')

        image = Image.new('RGB', (3060, 3060), (40, 40, 40))
        shrunk = _shrink_to_max_edge(image)
        self.assertEqual(shrunk.size, (1920, 1920))

    def test_shrink_over_max_edge_portrait(self):
        """Non-square large frames keep aspect ratio when shrunk."""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed')

        w, h = 2400, 3200
        image = Image.new('RGB', (w, h), (40, 40, 40))
        shrunk = _shrink_to_max_edge(image)
        self.assertEqual(max(shrunk.size), PLACARD_MAX_EDGE_PX)
        self.assertAlmostEqual(shrunk.width / shrunk.height, w / h, places=4)

    def test_at_max_edge_unchanged(self):
        """Images at exactly 1920 px longest side are not resampled."""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed')

        image = Image.new('RGB', (1920, 1920), (10, 10, 10))
        self.assertIs(_shrink_to_max_edge(image), image)

        image2 = Image.new('RGB', (1920, 1080), (10, 10, 10))
        self.assertIs(_shrink_to_max_edge(image2), image2)

    def test_below_max_edge_unchanged(self):
        """Sub-1920 images return the same PIL object."""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed')

        image = Image.new('RGB', (1600, 1200), (10, 10, 10))
        self.assertIs(_shrink_to_max_edge(image), image)

    def test_shrink_bytes_preserves_small_upload_bytes(self):
        """ocr-qty path keeps original bytes when no downscale is needed."""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed')

        buf = BytesIO()
        Image.new('RGB', (1280, 720), (5, 5, 5)).save(buf, format='JPEG', quality=90)
        original = buf.getvalue()
        self.assertIs(shrink_placard_upload_bytes(original), original)

    def test_shrink_bytes_returns_garbage_unchanged(self):
        """Non-image bytes pass through so downstream OCR can fail quietly."""
        garbage = b'fake-image-bytes'
        self.assertIs(shrink_placard_upload_bytes(garbage), garbage)

    def test_crop_then_shrink_matches_fullres_fractions(self):
        """Crop uses upload fractions first; shrink scales the cropped result."""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed')

        w, h = 4080, 3060
        image = Image.new('RGB', (w, h), (200, 200, 200))
        patch_box = (3300, 150, 3600, 450)
        from PIL import ImageDraw

        ImageDraw.Draw(image).rectangle(patch_box, fill=(255, 0, 0))

        crop = {'left': 0.25, 'top': 0.0, 'right': 1.0, 'bottom': 1.0}
        cropped = _apply_normalized_crop(image, crop)
        shrunk = _shrink_to_max_edge(cropped)

        crop_left_px = int(0.25 * w)
        self.assertEqual(cropped.size, (w - crop_left_px, h))
        self.assertEqual(max(shrunk.size), PLACARD_MAX_EDGE_PX)

        scale = PLACARD_MAX_EDGE_PX / max(cropped.size)
        patch_center = (
            (patch_box[0] + patch_box[2]) // 2,
            (patch_box[1] + patch_box[3]) // 2,
        )
        local_x = int((patch_center[0] - crop_left_px) * scale)
        local_y = int(patch_center[1] * scale)
        r, g, b = shrunk.getpixel((local_x, local_y))
        self.assertGreater(r, 200)
        self.assertLess(g, 80)
        self.assertLess(b, 80)

    def test_read_placard_still_applies_shrink_after_crop(self):
        """End-to-end: crop on a large upload then shrink inside read_placard_still."""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed')

        from unittest.mock import patch

        w, h = 4080, 3060
        image = Image.new('RGB', (w, h), (180, 180, 180))
        buf = BytesIO()
        image.save(buf, format='JPEG', quality=90)
        image_bytes = buf.getvalue()

        seen_sizes: list[tuple[int, int]] = []

        def capture_zxing(img):
            seen_sizes.append(img.size)
            return []

        with (
            patch(
                'plugin.builtin.barcodes.placard_read._decode_with_zxing',
                side_effect=capture_zxing,
            ),
            patch(
                'plugin.builtin.barcodes.placard_read._ocr_qty_bytes',
                return_value=(None, ''),
            ),
            patch(
                'plugin.builtin.barcodes.placard_read.ocr_order_header_fallback',
                return_value={},
            ),
        ):
            read_placard_still(
                image_bytes,
                user=None,
                crop={'left': 0.25, 'top': 0.0, 'right': 1.0, 'bottom': 1.0},
            )

        self.assertEqual(len(seen_sizes), 1)
        self.assertEqual(max(seen_sizes[0]), PLACARD_MAX_EDGE_PX)
