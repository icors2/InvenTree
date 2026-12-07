"""OCR fallback for large printed ORD header lines on shop-floor placards."""

from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from typing import Any

import structlog

from plugin.builtin.barcodes.placard_ocr import (
    normalize_ocr_digit_run,
    preprocess_placard_image,
)
from plugin.builtin.barcodes.shop_floor_barcode import normalize_barcode

logger = structlog.get_logger('inventree')

HEADER_ORD_TOKEN = re.compile(r'\b([A-Z]{2,8}ORD[0-9OIl]{6,8})\b', re.IGNORECASE)

# Maps OCR header prefix (letters before the digit run) to the barcode order prefix.
# Only listed prefixes auto-fill MO/SO; others return a text hint for the operator.
ORDER_HEADER_PREFIX_MAP: dict[str, str] = {'FABORD': 'FAB'}

OCR_HEADER_TIMEOUT_SEC = 3.0


def select_best_order_ref(candidates: list[str]) -> str | None:
    """Pick the longest, most complete order barcode (prefer extra dash segments)."""
    if not candidates:
        return None
    return max(candidates, key=lambda ref: (ref.count('-'), len(ref)))


def parse_ord_header_token(token: str) -> tuple[str | None, str | None]:
    """Parse FABORD0012345-style header text into order ref or an unmapped hint.

    Returns:
        (order_ref, text_hint): ``order_ref`` when a configured prefix maps cleanly;
        otherwise ``(None, normalized_token)`` for operator confirmation.
    """
    cleaned = normalize_barcode(token).upper()
    if not cleaned:
        return None, None

    match = HEADER_ORD_TOKEN.search(cleaned.replace(' ', ''))
    if not match:
        return None, None

    raw = match.group(1).upper()
    ord_idx = raw.find('ORD')
    if ord_idx < 2:
        return None, raw

    prefix_key = raw[: ord_idx + 3]
    digit_part = normalize_ocr_digit_run(raw[ord_idx + 3 :])
    if not digit_part.isdigit():
        return None, raw

    mapped_prefix = ORDER_HEADER_PREFIX_MAP.get(prefix_key)
    if not mapped_prefix:
        return None, raw

    if len(digit_part) < 6:
        return None, raw

    # Header carries a 7-digit (or occasionally 6-digit) run without line/op suffix.
    order_ref = f'{mapped_prefix}{digit_part[:7]}'
    return order_ref, None


def extract_ord_header_from_text(
    text: str,
) -> tuple[str | None, str | None, str | None]:
    """Return (order_ref, text_hint, matched_token) from OCR text."""
    if not text:
        return None, None, None

    for match in HEADER_ORD_TOKEN.finditer(text.upper().replace('\n', ' ')):
        token = match.group(1).upper()
        order_ref, hint = parse_ord_header_token(token)
        if order_ref:
            return order_ref, None, token
        if hint:
            return None, hint, token

    return None, None, None


def _part_barcode_bbox(barcodes: list[dict[str, Any]]) -> dict[str, int] | None:
    for entry in barcodes:
        bbox = entry.get('bbox')
        if bbox:
            return bbox
    return None


def crop_header_text_region(image, barcodes: list[dict[str, Any]] | None = None):
    """Crop the large printed header band below the part number when possible."""
    w, h = image.size
    part_bbox = _part_barcode_bbox(barcodes or [])

    if part_bbox:
        top = min(h - 8, max(0, int(part_bbox['bottom']) + int(0.02 * h)))
        bottom = min(h, top + int(0.22 * h))
        if bottom <= top + 12:
            top = int(0.18 * h)
            bottom = int(0.42 * h)
        return image.crop((0, top, w, bottom))

    top = int(0.20 * h)
    bottom = int(0.45 * h)
    return image.crop((0, top, w, bottom))


def _tesseract_string(image, *, timeout_sec: float = OCR_HEADER_TIMEOUT_SEC) -> str:
    try:
        import pytesseract
    except ImportError:
        return ''

    proc = preprocess_placard_image(image)

    def run():
        return pytesseract.image_to_string(proc) or ''

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(run).result(timeout=timeout_sec)
    except FuturesTimeoutError:
        logger.warning('placard_order_header: OCR timed out')
        return ''
    except Exception as exc:
        logger.debug('placard_order_header: OCR failed', error=str(exc))
        return ''


def ocr_order_header_fallback(
    image, *, barcodes: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    """Run offline OCR on the header band when barcodes did not yield an order ref."""
    result: dict[str, Any] = {
        'order_header_ocr_used': False,
        'order_header_ocr_text': '',
    }

    try:
        crop = crop_header_text_region(image, barcodes)
        raw = _tesseract_string(crop)
        result['order_header_ocr_text'] = raw.strip()

        order_ref, hint, _token = extract_ord_header_from_text(raw)
        if order_ref:
            result['order_ref'] = order_ref
            result['order_ref_source'] = 'text'
            result['order_header_ocr_used'] = True
            return result

        if hint:
            result['order_ref_text_hint'] = hint
            result['order_header_ocr_used'] = True
            return result
    except Exception as exc:
        logger.debug('placard_order_header: fallback failed', error=str(exc))

    return result


__all__ = [
    'ORDER_HEADER_PREFIX_MAP',
    'extract_ord_header_from_text',
    'ocr_order_header_fallback',
    'parse_ord_header_token',
    'select_best_order_ref',
]
