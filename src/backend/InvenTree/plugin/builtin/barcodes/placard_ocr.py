"""OCR helpers for shop-floor placard quantity text (local Tesseract only)."""

from __future__ import annotations

import io
import re

import structlog

logger = structlog.get_logger('inventree')

# Tolerant match: first quantity after QTY, ignore OF / NEXT OP counts.
QTY_TEXT_PATTERN = re.compile(r'Q\s*T\s*Y\s*[:.]?\s*([0-9OIl]{1,6})', re.IGNORECASE)


def normalize_ocr_digit_run(value: str) -> str:
    """Map common OCR confusions in digit runs (O→0, l/I→1)."""
    chars: list[str] = []
    for ch in value:
        if ch in 'Oo':
            chars.append('0')
        elif ch in 'lI':
            chars.append('1')
        else:
            chars.append(ch)
    return ''.join(chars)


def extract_qty_from_ocr_text(text: str) -> int | None:
    """Parse placard quantity from OCR text; None if not found."""
    if not text:
        return None

    match = QTY_TEXT_PATTERN.search(text)
    if not match:
        return None

    digits = normalize_ocr_digit_run(match.group(1))
    if not digits.isdigit():
        return None

    qty = int(digits)
    if qty <= 0 or qty > 999_999:
        return None

    return qty


def preprocess_placard_image(image):
    """Grayscale + simple threshold for label OCR."""
    from PIL import ImageOps

    gray = ImageOps.grayscale(image)
    # Slight contrast before binarization
    boosted = ImageOps.autocontrast(gray)
    return boosted.point(lambda pix: 255 if pix > 150 else 0, mode='1')


def _otsu_threshold(histogram: list[int]) -> int:
    """Otsu threshold from a 256-bin grayscale histogram."""
    total = sum(histogram)
    if total <= 0:
        return 150

    sum_total = sum(i * histogram[i] for i in range(256))
    sum_b = 0
    w_b = 0
    max_var = -1.0
    threshold = 150

    for t in range(256):
        w_b += histogram[t]
        if w_b <= 0:
            continue
        w_f = total - w_b
        if w_f <= 0:
            break
        sum_b += t * histogram[t]
        m_b = sum_b / w_b
        m_f = (sum_total - sum_b) / w_f
        var_between = w_b * w_f * (m_b - m_f) ** 2
        if var_between > max_var:
            max_var = var_between
            threshold = t

    return threshold


def preprocess_placard_image_otsu(image):
    """Grayscale + Otsu binarization (for upscaled header OCR passes)."""
    from PIL import ImageOps

    gray = ImageOps.grayscale(image)
    boosted = ImageOps.autocontrast(gray)
    hist = boosted.histogram()
    thresh = _otsu_threshold(hist)
    return boosted.point(lambda pix: 255 if pix > thresh else 0, mode='1')


def ocr_placard_image_bytes(image_bytes: bytes) -> tuple[int | None, str]:
    """Run local OCR on a JPEG/PNG frame; fail quietly."""
    if not image_bytes:
        return None, ''

    try:
        from PIL import Image

        from plugin.builtin.barcodes.placard_tesseract import image_to_string
    except ImportError:
        logger.debug('placard_ocr: pytesseract/Pillow not installed')
        return None, ''

    try:
        image = Image.open(io.BytesIO(image_bytes))
        processed = preprocess_placard_image(image)
        raw_text = image_to_string(processed) or ''
        qty = extract_qty_from_ocr_text(raw_text)
        return qty, raw_text
    except Exception as exc:
        logger.debug('placard_ocr: OCR failed', error=str(exc))
        return None, ''
