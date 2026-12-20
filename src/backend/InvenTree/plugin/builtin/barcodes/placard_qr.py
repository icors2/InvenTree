"""Parse structured shop-floor placard QR payloads (pipe-delimited KEY:value)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime

from plugin.builtin.barcodes.shop_floor_barcode_helpers import (
    DEFAULT_ORDER_REF_REGEX,
    normalize_barcode,
)

KNOWN_PLACARD_QR_KEYS = frozenset({'V', 'PN', 'MO', 'QTY', 'OF', 'OP', 'DUE'})

_PLACARD_QR_MARKER = re.compile(
    r'(?:^|\|)\s*(?:V|PN|MO|QTY|OF|OP|DUE)\s*:',
    re.IGNORECASE,
)
_SEGMENT_RE = re.compile(r'^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$')
_DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


@dataclass(frozen=True)
class ParsedPlacardQr:
    """Normalized fields from a structured placard QR code."""

    pn: str
    mo: str | None = None
    qty: int | None = None
    of_value: str | None = None
    op: str | None = None
    due: str | None = None
    version: str | None = None


def looks_like_structured_placard_qr(text: str) -> bool:
    """Heuristic: text resembles a placard QR payload (not a plain IPN barcode)."""
    data = normalize_barcode(text)
    if not data:
        return False

    if '|' not in data:
        return bool(re.match(r'^PN\s*:', data, re.IGNORECASE))

    return _PLACARD_QR_MARKER.search(data) is not None


def _parse_qty(raw: str) -> int | None:
    value = raw.strip()
    if not value.isdigit():
        return None
    qty = int(value)
    if qty <= 0 or qty > 999_999:
        return None
    return qty


def _parse_due(raw: str) -> str | None:
    value = raw.strip()
    if not _DATE_RE.fullmatch(value):
        return None
    try:
        datetime.strptime(value, '%Y-%m-%d')
    except ValueError:
        return None
    return value


def parse_structured_placard_qr(
    text: str,
    order_regex: str = DEFAULT_ORDER_REF_REGEX,
) -> ParsedPlacardQr | None:
    """Parse placard QR text; None if not a valid structured placard payload.

    ``order_regex`` is accepted for call-site compatibility; explicit ``MO:``
    values are not validated against it (use ``matches_order_ref`` for 1D scans).
    """
    _ = order_regex
    data = normalize_barcode(text)
    if not data or not looks_like_structured_placard_qr(data):
        return None

    segments = [segment.strip() for segment in data.split('|') if segment.strip()]
    if not segments:
        return None

    fields: dict[str, str] = {}
    for segment in segments:
        match = _SEGMENT_RE.fullmatch(segment)
        if not match:
            return None
        key = match.group(1).strip().upper()
        value = match.group(2).strip()
        if key not in KNOWN_PLACARD_QR_KEYS:
            continue
        if not value:
            return None
        fields[key] = value

    pn = fields.get('PN')
    if not pn:
        return None

    mo_raw = fields.get('MO')
    mo = normalize_barcode(mo_raw).upper() if mo_raw else None
    if not mo:
        mo = None

    qty = _parse_qty(fields['QTY']) if 'QTY' in fields else None

    of_value = fields.get('OF')
    op = fields.get('OP')
    due = _parse_due(fields['DUE']) if 'DUE' in fields else None
    version = fields.get('V')

    return ParsedPlacardQr(
        pn=pn,
        mo=mo,
        qty=qty,
        of_value=of_value,
        op=op,
        due=due,
        version=version,
    )


def structured_placard_qr_to_response_fields(
    parsed: ParsedPlacardQr,
) -> dict[str, str | int]:
    """Extra placard QR metadata for API consumers (no model lookups)."""
    out: dict[str, str | int] = {}
    if parsed.version is not None:
        out['v'] = parsed.version
    if parsed.of_value is not None:
        out['of'] = parsed.of_value
    if parsed.op is not None:
        out['op'] = parsed.op
    if parsed.due is not None:
        out['due'] = parsed.due
    return out