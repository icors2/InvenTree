"""OCR fallback for large printed ORD header lines on shop-floor placards."""

from __future__ import annotations

import re
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from dataclasses import dataclass
from typing import Any

import structlog

from plugin.builtin.barcodes.placard_ocr import (
    normalize_ocr_digit_run,
    preprocess_placard_image,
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


def select_best_order_ref(candidates: list[str]) -> str | None:
    """Pick the longest, most complete order barcode (prefer extra dash segments)."""
    if not candidates:
        return None
    return max(candidates, key=lambda ref: (ref.count('-'), len(ref)))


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
    """Merge classifications from every ORD token in one OCR string."""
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


def _prepare_ocr_image(image, *, upscale: bool = False):
    from PIL import Image

    work = image
    if upscale:
        w, h = work.size
        work = work.resize((w * 2, h * 2), Image.Resampling.LANCZOS)
    return preprocess_placard_image(work)


def _tesseract_string(
    image,
    *,
    timeout_sec: float = OCR_HEADER_TIMEOUT_SEC,
    psm: int | None = None,
    upscale: bool = False,
) -> str:
    try:
        import pytesseract
    except ImportError:
        return ''

    proc = _prepare_ocr_image(image, upscale=upscale)
    config = f'--psm {psm}' if psm is not None else ''

    def run():
        if config:
            return pytesseract.image_to_string(proc, config=config) or ''
        return pytesseract.image_to_string(proc) or ''

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(run).result(timeout=timeout_sec)
    except FuturesTimeoutError:
        logger.warning('placard_order_header: OCR timed out', psm=psm)
        return ''
    except Exception as exc:
        logger.debug('placard_order_header: OCR failed', error=str(exc), psm=psm)
        return ''


def _iter_ocr_pass_specs(*, rotated: bool) -> Iterator[tuple[int | None, bool]]:
    """PSM / upscale attempts; rotated frames add line/block modes.

    Yields:
        Tuple of Tesseract PSM mode (None for default) and whether to 2x upscale.
    """
    yield None, False
    if not rotated:
        return
    yield 6, False
    yield 6, True
    yield 11, True


def _region_pass_order(
    width: int, height: int, part_bbox: dict[str, int] | None, *, rotated: bool
) -> list[tuple[str, tuple[int, int, int, int], int | None, bool]]:
    regions = iter_header_ocr_regions(width, height, part_bbox if not rotated else None)
    if rotated:
        regions = [r for r in regions if r[0] in ('top_sixty', 'full_frame')]
    plan: list[tuple[str, tuple[int, int, int, int], int | None, bool]] = []
    for name, box in regions:
        for psm, upscale in _iter_ocr_pass_specs(rotated=rotated):
            plan.append((name, box, psm, upscale))
    return plan


def _scan_frame_for_header_tokens(
    image, *, part_bbox: dict[str, int] | None, deadline: float, rotated: bool
) -> tuple[str, set[str], list[str]]:
    """Run OCR passes on one frame orientation; collect order refs and hints."""
    w, h = image.size
    chunks: list[str] = []
    order_refs: set[str] = set()
    hints: list[str] = []

    for _name, box, psm, upscale in _region_pass_order(
        w, h, part_bbox, rotated=rotated
    ):
        remaining = deadline - time.monotonic()
        if remaining < 0.05:
            break
        if len(order_refs) > 1:
            break

        crop = image.crop(box)
        raw = _tesseract_string(crop, timeout_sec=remaining, psm=psm, upscale=upscale)
        if raw.strip():
            chunks.append(raw.strip())

        classified = classify_ord_header_text(raw)
        if classified.order_ref:
            order_refs.add(classified.order_ref)
        elif classified.hint:
            hints.append(classified.hint)
        if len(order_refs) > 1:
            break
        if len(order_refs) == 1:
            # First valid exact-7 hit — skip wider / slower passes on this frame.
            break

    return '\n'.join(chunks), order_refs, hints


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

        combined_parts: list[str] = []
        all_order_refs: set[str] = set()
        all_hints: list[str] = []

        text, refs, hints = _scan_frame_for_header_tokens(
            image, part_bbox=part_bbox, deadline=deadline, rotated=False
        )
        if text:
            combined_parts.append(text)
        all_order_refs.update(refs)
        all_hints.extend(hints)

        try_rotations = _bbox_is_vertical(part_bbox) or not all_order_refs
        if try_rotations and time.monotonic() < deadline and len(all_order_refs) <= 1:
            for angle in (90, 270):
                if time.monotonic() >= deadline or len(all_order_refs) > 1:
                    break
                rotated = image.rotate(angle, expand=True, fillcolor='white')
                text, refs, hints = _scan_frame_for_header_tokens(
                    rotated, part_bbox=None, deadline=deadline, rotated=True
                )
                if text:
                    combined_parts.append(text)
                all_order_refs.update(refs)
                all_hints.extend(hints)
                if len(all_order_refs) == 1 and not hints:
                    break

        combined = '\n'.join(combined_parts)
        order_ref, hint = resolve_collected_header_reads(all_order_refs, all_hints)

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
    'classify_ord_header_token',
    'crop_header_text_region',
    'extract_ord_header_from_text',
    'find_ord_header_tokens',
    'iter_header_ocr_regions',
    'ocr_order_header_fallback',
    'parse_ord_header_token',
    'resolve_collected_header_reads',
    'select_best_order_ref',
]
