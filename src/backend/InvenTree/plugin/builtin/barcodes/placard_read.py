"""Decode shop-floor placard still photos (zxing-cpp + Tesseract)."""

from __future__ import annotations

import io
from typing import Any

import structlog

from part.models import Part
from plugin import registry
from plugin.builtin.barcodes.mo_lookup_db import enrich_placard_payload_with_mo_lookup
from plugin.builtin.barcodes.placard_fields import (
    apply_parsed_placard_qr_to_payload,
    placard_matched_part_payload,
)
from plugin.builtin.barcodes.placard_ocr import (
    extract_qty_from_ocr_text,
    ocr_placard_image_bytes,
    preprocess_placard_image,
)
from plugin.builtin.barcodes.placard_order_header import (
    ocr_order_header_fallback,
    select_best_order_ref,
)
from plugin.builtin.barcodes.placard_qr import (
    ParsedPlacardQr,
    looks_like_structured_placard_qr,
    parse_structured_placard_qr,
)
from plugin.builtin.barcodes.shop_floor_barcode_helpers import (
    DEFAULT_ORDER_REF_REGEX,
    match_part_by_ipn,
    matches_order_ref,
    normalize_barcode,
    resolve_stock_location_by_name,
)
from stock.models import StockLocation
from users.permissions import check_user_permission

logger = structlog.get_logger('inventree')

MAX_IMAGE_BYTES = 12 * 1024 * 1024
# Largest placard still edge before decode/OCR (Android uploads are often ~3060px).
PLACARD_MAX_EDGE_PX = 1920
PLACARD_JPEG_QUALITY = 92


def _bbox_from_position(position) -> dict[str, int]:
    xs = [
        position.top_left.x,
        position.top_right.x,
        position.bottom_right.x,
        position.bottom_left.x,
    ]
    ys = [
        position.top_left.y,
        position.top_right.y,
        position.bottom_right.y,
        position.bottom_left.y,
    ]
    return {
        'left': int(min(xs)),
        'top': int(min(ys)),
        'right': int(max(xs)),
        'bottom': int(max(ys)),
    }


def _decode_with_zxing(image) -> list[dict[str, Any]]:
    try:
        import zxingcpp
    except ImportError:
        logger.debug('placard_read: zxing-cpp not installed')
        return []

    hits: dict[str, dict[str, Any]] = {}

    def absorb(img, *, bbox_scale: float = 1.0, include_bbox: bool = True):
        try:
            for result in zxingcpp.read_barcodes(img):
                text = normalize_barcode(result.text or '')
                if not text:
                    continue
                key = text.upper()
                if key in hits:
                    continue
                entry: dict[str, Any] = {
                    'text': text,
                    'format': str(result.format.name),
                }
                if include_bbox:
                    bbox = _bbox_from_position(result.position)
                    if bbox_scale not in (0.0, 1.0):
                        inv = 1.0 / bbox_scale
                        bbox = {k: int(v * inv) for k, v in bbox.items()}
                    entry['bbox'] = bbox
                hits[key] = entry
        except Exception as exc:
            logger.debug('placard_read: zxing pass failed', error=str(exc))

    absorb(image)

    texts_before = len(hits)
    if texts_before == 0:
        try:
            absorb(image.rotate(90, expand=True), include_bbox=False)
        except Exception:
            pass

    if len(hits) == texts_before and max(image.size) > 1600:
        try:
            from PIL import Image

            scale = 1600 / max(image.size)
            w = max(1, int(image.width * scale))
            h = max(1, int(image.height * scale))
            absorb(image.resize((w, h), Image.Resampling.LANCZOS), bbox_scale=scale)
        except Exception:
            pass

    return list(hits.values())


def _load_image(image_bytes: bytes):
    from PIL import Image

    return Image.open(io.BytesIO(image_bytes)).convert('RGB')


def _shrink_to_max_edge(image, max_edge: int = PLACARD_MAX_EDGE_PX):
    """Scale down so the longest side is at most ``max_edge``; keep aspect ratio."""
    from PIL import Image

    w, h = image.size
    longest = max(w, h)
    if longest <= max_edge:
        return image
    scale = max_edge / longest
    nw = max(1, int(w * scale))
    nh = max(1, int(h * scale))
    return image.resize((nw, nh), Image.Resampling.LANCZOS)


def shrink_placard_upload_bytes(image_bytes: bytes) -> bytes:
    """Downscale oversized placard JPEG/PNG bytes before OCR-only endpoints."""
    if not image_bytes:
        return image_bytes
    try:
        image = _load_image(image_bytes)
    except Exception:
        # Unreadable uploads are handled quietly by ``ocr_placard_image_bytes``.
        return image_bytes
    shrunk = _shrink_to_max_edge(image)
    if shrunk.size == image.size:
        return image_bytes
    buf = io.BytesIO()
    shrunk.save(buf, format='JPEG', quality=PLACARD_JPEG_QUALITY)
    return buf.getvalue()


def _apply_normalized_crop(image, crop: dict[str, float] | None):
    if not crop:
        return image
    w, h = image.size
    left = int(max(0, min(1, crop.get('left', 0))) * w)
    top = int(max(0, min(1, crop.get('top', 0))) * h)
    right = int(max(0, min(1, crop.get('right', 1))) * w)
    bottom = int(max(0, min(1, crop.get('bottom', 1))) * h)
    if right <= left + 8 or bottom <= top + 8:
        return image
    return image.crop((left, top, right, bottom))


def _upscale_for_retry(image):
    from PIL import Image

    w, h = image.size
    scale = 2 if max(w, h) < 900 else 1.5
    nw = min(4000, int(w * scale))
    nh = min(4000, int(h * scale))
    return image.resize((nw, nh), Image.Resampling.LANCZOS)


def _ocr_qty_bytes(image_bytes: bytes) -> tuple[int | None, str]:
    qty, raw = ocr_placard_image_bytes(image_bytes)
    if qty is not None:
        return qty, raw
    try:
        from plugin.builtin.barcodes.placard_tesseract import image_to_string

        image = _load_image(image_bytes)
        proc = preprocess_placard_image(_upscale_for_retry(image))
        raw = image_to_string(proc) or ''
        return extract_qty_from_ocr_text(raw), raw
    except Exception:
        return None, raw or ''


def _pick_structured_placard_qr(
    barcode_entries: list[dict[str, Any]], order_regex: str
) -> ParsedPlacardQr | None:
    """Prefer QR-formatted decodes, then any decode that looks like placard QR."""
    candidates: list[tuple[int, str]] = []
    for entry in barcode_entries:
        text = entry.get('text') or ''
        if not looks_like_structured_placard_qr(text):
            continue
        fmt = str(entry.get('format') or '').upper()
        priority = 0 if 'QR' in fmt else 1
        candidates.append((priority, text))

    candidates.sort(key=lambda item: item[0])
    for _priority, text in candidates:
        parsed = parse_structured_placard_qr(text, order_regex)
        if parsed is not None:
            return parsed
    return None


def read_placard_still(
    image_bytes: bytes,
    user,
    order_regex: str = DEFAULT_ORDER_REF_REGEX,
    *,
    crop: dict[str, float] | None = None,
    expect: str | None = None,
    crop_retry: bool = False,
    ocr_fallback: bool = True,
) -> dict[str, Any]:
    """Decode a placard still image in memory; never persists the image."""
    if not image_bytes or len(image_bytes) > MAX_IMAGE_BYTES:
        return {'barcodes': []}

    image = _load_image(image_bytes)
    image = _apply_normalized_crop(image, crop)
    image = _shrink_to_max_edge(image)

    if crop_retry:
        image = _upscale_for_retry(image)

    buf = io.BytesIO()
    image.save(buf, format='JPEG', quality=PLACARD_JPEG_QUALITY)
    working_bytes = buf.getvalue()

    barcode_entries = _decode_with_zxing(image)
    texts = [entry['text'] for entry in barcode_entries]

    payload: dict[str, Any] = {'barcodes': barcode_entries}

    parsed_qr = _pick_structured_placard_qr(barcode_entries, order_regex)
    if parsed_qr is not None:
        apply_parsed_placard_qr_to_payload(
            payload, parsed_qr, user, expect=expect, from_qr=True
        )
        if expect in (None, 'location', 'placard'):
            for text in texts:
                if looks_like_structured_placard_qr(text):
                    continue
                location, err = resolve_stock_location_by_name(text)
                if err:
                    payload['error'] = str(err)
                    break
                if location and check_user_permission(user, StockLocation, 'view'):
                    label = StockLocation.barcode_model_type()
                    payload[label] = location.format_matched_response(user=user)
                    break
        return payload

    order_candidates: list[str] = []

    for text in texts:
        if matches_order_ref(text, order_regex):
            order_candidates.append(normalize_barcode(text).upper())

    if order_candidates and expect in (None, 'order', 'placard'):
        payload['order_ref'] = select_best_order_ref(order_candidates)
        payload['order_ref_source'] = 'barcode'

    if expect in (None, 'part', 'placard'):
        for text in texts:
            part = match_part_by_ipn(text)
            if part and check_user_permission(user, Part, 'view'):
                payload['part'] = placard_matched_part_payload(part, user)
                break
        if 'part' not in payload:
            from stock.quick_count_pending_part import pick_unmatched_part_ipn

            unmatched = pick_unmatched_part_ipn(texts, order_regex)
            if unmatched:
                payload['unmatched_part_ipn'] = unmatched

    if expect in (None, 'location', 'placard'):
        for text in texts:
            location, err = resolve_stock_location_by_name(text)
            if err:
                payload['error'] = str(err)
                break
            if location and check_user_permission(user, StockLocation, 'view'):
                label = StockLocation.barcode_model_type()
                payload[label] = location.format_matched_response(user=user)
                break

    if ocr_fallback:
        qty, raw_text = _ocr_qty_bytes(working_bytes)
        if raw_text:
            payload['raw_text'] = raw_text
        if qty is not None and expect in (None, 'qty', 'placard'):
            payload['qty'] = qty

    if expect == 'order' and 'order_ref' not in payload:
        for text in texts:
            part = match_part_by_ipn(text)
            if part:
                continue
            if matches_order_ref(text, order_regex):
                payload['order_ref'] = normalize_barcode(text).upper()
                payload['order_ref_source'] = 'barcode'

    if 'order_ref' not in payload and expect in (None, 'order', 'placard'):
        try:
            header = ocr_order_header_fallback(
                image, barcodes=barcode_entries, expect=expect, crop_retry=crop_retry
            )
        except Exception as exc:
            logger.debug('placard_read: order header fallback failed', error=str(exc))
        else:
            if header.get('order_header_ocr_text'):
                payload['order_header_ocr_text'] = header['order_header_ocr_text']
            if header.get('order_header_ocr_used'):
                payload['order_header_ocr_used'] = True
            if header.get('order_ref'):
                payload['order_ref'] = header['order_ref']
                payload['order_ref_source'] = header.get('order_ref_source', 'text')
            elif header.get('order_ref_text_hint'):
                payload['order_ref_text_hint'] = header['order_ref_text_hint']

    mo_lookup_plugin = None
    try:
        mo_lookup_plugin = registry.get_plugin('shopfloorbarcode')
    except Exception:
        # SimpleTestCase and other no-DB contexts must not query PluginConfig.
        pass
    enrich_placard_payload_with_mo_lookup(
        payload, user, mo_lookup_plugin, expect=expect
    )

    return payload
