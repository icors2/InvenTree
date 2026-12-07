"""OCR fallback for large printed ORD header lines on shop-floor placards."""

from __future__ import annotations

import re
import time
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


def _part_barcode_bbox(barcodes: list[dict[str, Any]] | None) -> dict[str, int] | None:
    for entry in barcodes or []:
        bbox = entry.get('bbox')
        if bbox:
            return bbox
    return None


def _bbox_is_vertical(bbox: dict[str, int] | None) -> bool:
    if not bbox:
        return False
    width = max(1, int(bbox['right']) - int(bbox['left']))
    height = max(1, int(bbox['bottom']) - int(bbox['top']))
    return height > width * 1.2


def iter_header_ocr_regions(
    width: int, height: int, part_bbox: dict[str, int] | None
) -> list[tuple[str, tuple[int, int, int, int]]]:
    """Return named crop boxes for header OCR (above barcode, then wider fallbacks)."""
    w, h = int(width), int(height)
    regions: list[tuple[str, tuple[int, int, int, int]]] = []

    if part_bbox:
        top_edge = max(0, int(part_bbox['top']) - max(4, int(0.01 * h)))
        if top_edge >= 24:
            regions.append(('above_part_barcode', (0, 0, w, top_edge)))

    regions.append(('top_sixty', (0, 0, w, max(24, int(0.60 * h)))))
    regions.append(('full_frame', (0, 0, w, h)))
    return regions


def crop_header_text_region(image, barcodes: list[dict[str, Any]] | None = None):
    """Crop the primary header band above the part barcode (legacy helper for tests)."""
    w, h = image.size
    part_bbox = _part_barcode_bbox(barcodes)
    for name, box in iter_header_ocr_regions(w, h, part_bbox):
        if name == 'above_part_barcode':
            return image.crop(box)
    return image.crop((0, 0, w, max(24, int(0.60 * h))))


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


def _ocr_regions_until_match(
    image, *, part_bbox: dict[str, int] | None, deadline: float
) -> tuple[str, str | None, str | None]:
    """OCR named regions until an ORD token is found or time runs out."""
    w, h = image.size
    chunks: list[str] = []

    for _name, box in iter_header_ocr_regions(w, h, part_bbox):
        remaining = deadline - time.monotonic()
        if remaining < 0.05:
            break
        crop = image.crop(box)
        raw = _tesseract_string(crop, timeout_sec=remaining)
        if raw.strip():
            chunks.append(raw.strip())
        order_ref, hint, _ = extract_ord_header_from_text(raw)
        if order_ref or hint:
            return '\n'.join(chunks), order_ref, hint

    combined = '\n'.join(chunks)
    order_ref, hint, _ = extract_ord_header_from_text(combined)
    return combined, order_ref, hint


def ocr_order_header_fallback(
    image, *, barcodes: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    """Run offline OCR on header bands when barcodes did not yield an order ref."""
    result: dict[str, Any] = {
        'order_header_ocr_used': False,
        'order_header_ocr_text': '',
    }

    try:
        deadline = time.monotonic() + OCR_HEADER_TIMEOUT_SEC
        part_bbox = _part_barcode_bbox(barcodes)

        combined, order_ref, hint = _ocr_regions_until_match(
            image, part_bbox=part_bbox, deadline=deadline
        )

        try_rotations = _bbox_is_vertical(part_bbox) or (not order_ref and not hint)
        if try_rotations and time.monotonic() < deadline:
            for angle in (90, 270):
                if time.monotonic() >= deadline:
                    break
                rotated = image.rotate(angle, expand=True, fillcolor='white')
                rot_text, rot_ref, rot_hint = _ocr_regions_until_match(
                    rotated, part_bbox=None, deadline=deadline
                )
                if rot_text:
                    combined = '\n'.join(filter(None, [combined, rot_text]))
                if rot_ref:
                    order_ref = rot_ref
                    hint = None
                    break
                if rot_hint and not hint:
                    hint = rot_hint

        result['order_header_ocr_text'] = combined.strip()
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
    'crop_header_text_region',
    'extract_ord_header_from_text',
    'iter_header_ocr_regions',
    'ocr_order_header_fallback',
    'parse_ord_header_token',
    'select_best_order_ref',
]
