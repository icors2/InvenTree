"""Apply parsed placard fields (barcode or QR) onto read-placard API payloads."""

from __future__ import annotations

from typing import Any

from part.models import Part
from plugin.builtin.barcodes.placard_qr import (
    ParsedPlacardQr,
    structured_placard_qr_to_response_fields,
)
from plugin.builtin.barcodes.shop_floor_barcode_helpers import match_part_by_ipn
from users.permissions import check_user_permission


def placard_matched_part_payload(part: Part, user) -> dict[str, Any]:
    """read-placard part match with display fields for shop-floor clients."""
    payload = part.format_matched_response(user=user)
    payload['IPN'] = part.IPN or ''
    payload['name'] = part.name
    payload['full_name'] = part.full_name
    if part.description:
        payload['description'] = part.description
    return payload


def apply_parsed_placard_qr_to_payload(
    payload: dict[str, Any],
    parsed: ParsedPlacardQr,
    user,
    *,
    expect: str | None,
    from_qr: bool = True,
) -> None:
    """Merge structured placard QR values into an existing payload."""
    if from_qr:
        payload['placard_qr'] = True
        meta = structured_placard_qr_to_response_fields(parsed)
        if meta:
            payload['qr'] = meta

    if expect in (None, 'part', 'placard'):
        part = match_part_by_ipn(parsed.pn)
        if part and check_user_permission(user, Part, 'view'):
            payload['part'] = placard_matched_part_payload(part, user)
        elif not part:
            payload['unmatched_part_ipn'] = parsed.pn

    if parsed.mo and expect in (None, 'order', 'placard'):
        payload['order_ref'] = parsed.mo
        payload['order_ref_source'] = 'qr'

    if parsed.qty is not None and expect in (None, 'qty', 'placard'):
        payload['qty'] = parsed.qty
