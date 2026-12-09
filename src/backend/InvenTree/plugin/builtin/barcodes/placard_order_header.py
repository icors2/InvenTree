"""OCR fallback for large printed ORD header lines on shop-floor placards."""

from __future__ import annotations

import re
import time
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import structlog

from plugin.builtin.barcodes.placard_ocr import (
    normalize_ocr_digit_run,
    preprocess_placard_image,
    preprocess_placard_image_otsu,
)
from plugin.builtin.barcodes.shop_floor_barcode import normalize_barcode

logger = structlog.get_logger('inventree')

# Exactly seven OCR digit characters after ORD; token must not continue with alnum.
HEADER_ORD_TOKEN = re.compile(
    r'\b([A-Z]{2,8}ORD[0-9OIl]{7})(?![0-9A-Za-z])', re.IGNORECASE
)

ORDER_HEADER_DIGIT_LEN = 7

# Maps OCR header prefix (letters before the digit run) to the barcode order prefix.
# Only listed prefixes auto-fill MO/SO; others return a text hint for the operator.
ORDER_HEADER_PREFIX_MAP: dict[str, str] = {'FABORD': 'FAB'}

OCR_HEADER_TIMEOUT_SEC = 3.0
HEADER_OCR_MIN_DIMENSION_PX = 600


def select_best_order_ref(candidates: list[str]) -> str | None:
    """Pick the longest, most complete order barcode (prefer extra dash segments)."""
    if not candidates:
        return None
    return max(candidates, key=lambda ref: (ref.count('-'), len(ref)))


def should_skip_order_header_ocr(
    image, *, expect: str | None = None, crop_retry: bool = False
) -> bool:
    """Skip header OCR on crop retries, part/location-only reads, or tiny frames."""
    if crop_retry:
        return True
    if expect in ('part', 'location', 'qty'):
        return True
    w, h = image.size
    return min(int(w), int(h)) < HEADER_OCR_MIN_DIMENSION_PX


def _token_boundary_ok(text: str, start: int, end: int) -> bool:
    if start > 0 and text[start - 1].isalnum():
        return False
    return not (end < len(text) and text[end].isalnum())


def find_ord_header_tokens(text: str) -> list[str]:
    """Find ORD header tokens with exactly seven OCR digit characters."""
    if not text:
        return []
    upper = text.upper()
    tokens: list[str] = []
    for match in HEADER_ORD_TOKEN.finditer(upper):
        if _token_boundary_ok(upper, match.start(1), match.end(1)):
            tokens.append(match.group(1).upper())
    return tokens


@dataclass(frozen=True)
class _ClassifiedToken:
    order_ref: str | None = None
    hint: str | None = None


def classify_ord_header_token(token: str) -> _ClassifiedToken:
    """Classify one FABORD-style token; reject wrong-length digit runs."""
    cleaned = normalize_barcode(token).upper()
    if not cleaned:
        return _ClassifiedToken()

    ord_idx = cleaned.find('ORD')
    if ord_idx < 2:
        return _ClassifiedToken(hint=cleaned)

    prefix_key = cleaned[: ord_idx + 3]
    ocr_digits = cleaned[ord_idx + 3 :]
    if len(ocr_digits) != ORDER_HEADER_DIGIT_LEN:
        return _ClassifiedToken()

    digit_part = normalize_ocr_digit_run(ocr_digits)
    if len(digit_part) != ORDER_HEADER_DIGIT_LEN or not digit_part.isdigit():
        return _ClassifiedToken()

    hint_token = f'{prefix_key}{digit_part}'
    mapped_prefix = ORDER_HEADER_PREFIX_MAP.get(prefix_key)
    if mapped_prefix:
        return _ClassifiedToken(order_ref=f'{mapped_prefix}{digit_part}')
    return _ClassifiedToken(hint=hint_token)


def parse_ord_header_token(token: str) -> tuple[str | None, str | None]:
    """Parse one token into (order_ref, text_hint) for unit tests."""
    classified = classify_ord_header_token(token)
    return classified.order_ref, classified.hint


def classify_ord_header_text(text: str) -> _ClassifiedToken:
    """Merge classifications from every ORD token in one OCR text."""
    order_refs: set[str] = set()
    hints: list[str] = []

    for token in find_ord_header_tokens(text):
        classified = classify_ord_header_token(token)
        if classified.order_ref:
            order_refs.add(classified.order_ref)
        elif classified.hint:
            hints.append(classified.hint)

    if len(order_refs) > 1:
        return _ClassifiedToken(hint=sorted(order_refs)[0])
    if len(order_refs) == 1:
        return _ClassifiedToken(order_ref=next(iter(order_refs)))
    if hints:
        return _ClassifiedToken(hint=hints[0])
    return _ClassifiedToken()


def extract_ord_header_from_text(
    text: str,
) -> tuple[str | None, str | None, str | None]:
    """Return (order_ref, text_hint, matched_token) from OCR text."""
    classified = classify_ord_header_text(text)
    if classified.order_ref:
        return classified.order_ref, None, None
    if classified.hint:
        return None, classified.hint, None
    return None, None, None


def resolve_collected_header_reads(
    order_refs: set[str], hints: list[str]
) -> tuple[str | None, str | None]:
    """Choose auto-fill order ref or operator hint from all passes."""
    if len(order_refs) > 1:
        return None, sorted(order_refs)[0]
    if len(order_refs) == 1:
        return next(iter(order_refs)), None
    if hints:
        return None, hints[0]
    return None, None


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


def _rotation_angles(part_bbox: dict[str, int] | None) -> tuple[int, ...]:
    """Prefer 270° before 90° when the part barcode bbox is vertical."""
    if _bbox_is_vertical(part_bbox):
        return (270, 90)
    return (90, 270)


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


@dataclass(frozen=True)
class HeaderOcrPass:
    """One header OCR attempt (frame rotation, crop, Tesseract mode)."""

    rotation: int | None
    region_name: str
    psm: int | None
    upscale: bool


def _region_crop_box(
    width: int, height: int, part_bbox: dict[str, int] | None, region_name: str
) -> tuple[int, int, int, int]:
    for name, box in iter_header_ocr_regions(width, height, part_bbox):
        if name == region_name:
            return box
    raise ValueError(f'unknown header OCR region {region_name!r}')


def iter_global_header_ocr_pass_plan(
    width: int,
    height: int,
    part_bbox: dict[str, int] | None,
    *,
    rotation_angles: tuple[int, ...] = (90, 270),
) -> Iterator[HeaderOcrPass]:
    """Yield passes cheapest-first, interleaving rotations before slow upscale runs.

    Yields:
        HeaderOcrPass entries in execution order.
    """
    for name, _box in iter_header_ocr_regions(width, height, part_bbox):
        yield HeaderOcrPass(None, name, None, False)

    rot_region_names = ('top_sixty', 'full_frame')
    phases: list[tuple[int | None, bool]] = [
        (6, False),
        (None, False),
        (6, True),
        (11, True),
    ]
    for psm, upscale in phases:
        for region_name in rot_region_names:
            for angle in rotation_angles:
                yield HeaderOcrPass(angle, region_name, psm, upscale)


def crop_header_text_region(image, barcodes: list[dict[str, Any]] | None = None):
    """Crop the primary header band above the part barcode (legacy helper for tests)."""
    w, h = image.size
    part_bbox = _part_barcode_bbox(barcodes)
    for name, box in iter_header_ocr_regions(w, h, part_bbox):
        if name == 'above_part_barcode':
            return image.crop(box)
    return image.crop((0, 0, w, max(24, int(0.60 * h))))


def _prepare_ocr_image(image, *, upscale: bool = False):
    from PIL import Image

    work = image
    if upscale:
        w, h = work.size
        work = work.resize((w * 2, h * 2), Image.Resampling.LANCZOS)
        return preprocess_placard_image_otsu(work)
    return preprocess_placard_image(work)


def _tesseract_string(
    image,
    *,
    timeout_sec: float = OCR_HEADER_TIMEOUT_SEC,
    psm: int | None = None,
    upscale: bool = False,
) -> str:
    """Run Tesseract once; subprocess is killed when ``timeout_sec`` elapses."""
    try:
        from plugin.builtin.barcodes.placard_tesseract import image_to_string
    except ImportError:
        return ''

    budget = float(timeout_sec)
    if budget < 0.05:
        return ''

    proc = _prepare_ocr_image(image, upscale=upscale)
    config = f'--psm {psm}' if psm is not None else ''
    kwargs: dict[str, Any] = {'timeout': budget}
    try:
        if config:
            return image_to_string(proc, config=config, **kwargs) or ''
        return image_to_string(proc, **kwargs) or ''
    except Exception as exc:
        name = type(exc).__name__
        if name in ('TimeoutError', 'RuntimeError') and 'timeout' in str(exc).lower():
            logger.warning('placard_order_header: OCR timed out', psm=psm)
            return ''
        logger.debug('placard_order_header: OCR failed', error=str(exc), psm=psm)
        return ''


def _rotated_image(image, angle: int, cache: dict[int, Any]):
    if angle not in cache:
        cache[angle] = image.rotate(angle, expand=True, fillcolor='white')
    return cache[angle]


def ocr_order_header_fallback(
    image,
    *,
    barcodes: list[dict[str, Any]] | None = None,
    expect: str | None = None,
    crop_retry: bool = False,
) -> dict[str, Any]:
    """Run offline OCR on header bands when barcodes did not yield an order ref."""
    result: dict[str, Any] = {
        'order_header_ocr_used': False,
        'order_header_ocr_text': '',
    }

    if should_skip_order_header_ocr(image, expect=expect, crop_retry=crop_retry):
        return result

    try:
        deadline = time.monotonic() + OCR_HEADER_TIMEOUT_SEC
        part_bbox = _part_barcode_bbox(barcodes)
        w, h = image.size

        combined_parts: list[str] = []
        order_refs: set[str] = set()
        hints: list[str] = []
        rotation_cache: dict[int, Any] = {}

        plan = iter_global_header_ocr_pass_plan(
            w, h, part_bbox, rotation_angles=_rotation_angles(part_bbox)
        )

        for ocr_pass in plan:
            remaining = deadline - time.monotonic()
            if remaining < 0.05:
                break
            if len(order_refs) > 1:
                break
            if len(order_refs) == 1:
                break

            frame = (
                image
                if ocr_pass.rotation is None
                else _rotated_image(image, ocr_pass.rotation, rotation_cache)
            )
            fw, fh = frame.size
            bbox = part_bbox if ocr_pass.rotation is None else None
            box = _region_crop_box(fw, fh, bbox, ocr_pass.region_name)
            crop = frame.crop(box)
            raw = _tesseract_string(
                crop, timeout_sec=remaining, psm=ocr_pass.psm, upscale=ocr_pass.upscale
            )
            if raw.strip():
                combined_parts.append(raw.strip())

            classified = classify_ord_header_text(raw)
            if classified.order_ref:
                order_refs.add(classified.order_ref)
            elif classified.hint:
                hints.append(classified.hint)

        combined = '\n'.join(combined_parts)
        order_ref, hint = resolve_collected_header_reads(order_refs, hints)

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
    'HEADER_OCR_MIN_DIMENSION_PX',
    'ORDER_HEADER_PREFIX_MAP',
    'HeaderOcrPass',
    'classify_ord_header_token',
    'crop_header_text_region',
    'extract_ord_header_from_text',
    'find_ord_header_tokens',
    'iter_global_header_ocr_pass_plan',
    'iter_header_ocr_regions',
    'ocr_order_header_fallback',
    'parse_ord_header_token',
    'resolve_collected_header_reads',
    'select_best_order_ref',
    'should_skip_order_header_ocr',
]
