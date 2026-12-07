"""Quick Count Find — resolve in-stock rows by part IPN, MO/SO metadata, or location.

Plugin endpoint contract (POST JSON)::

    URL: /plugin/shopfloorbarcode/find/
    Request: {"search_type": "part"|"order"|"location", "query": "<string>"}
    Response: see ``execute_quick_count_find`` return shape.

MO/SO values live on ``StockItem.metadata['order_ref']`` (normalized uppercase).
Order search is exact case-insensitive match on the stored value. When the
query contains no ``-`` (header-only MO from OCR, e.g. ``ABC0012345``), rows
whose stored ref equals the query or starts with ``<query>-`` are included so
full barcode refs (``ABC0012345-002-0105``) are discoverable from a header scan.
Queries that already contain ``-`` use exact match only.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from django.db.models import Q

from part.models import Part, PartCategory
from plugin import registry
from stock.models import StockItem
from stock.quick_count_pending_part import (
    METADATA_FLAG,
    PLUGIN_SLUG,
    pending_category_name,
)
from stock.quick_count_subtract_plan import normalize_order_ref

SearchType = Literal['part', 'order', 'location']
FIND_RESULT_CAP = 200

VALID_SEARCH_TYPES = frozenset({'part', 'order', 'location'})


@dataclass(frozen=True)
class FindResultRow:
    location_pk: int
    location_name: str
    location_path: str
    part_pk: int
    part_ipn: str
    part_name: str
    part_pending: bool
    order_ref: str | None
    quantity: float
    updated: datetime
    mock: bool


def _pending_category_pk() -> int | None:
    plugin = registry.get_plugin(PLUGIN_SLUG, active=True)
    if plugin is None:
        return None
    name = pending_category_name(plugin)
    category = PartCategory.objects.filter(name__iexact=name).order_by('pk').first()
    return category.pk if category else None


def _part_pending(part: Part, pending_category_pk: int | None) -> bool:
    return bool(
        part.get_metadata(METADATA_FLAG)
        or (pending_category_pk and part.category_id == pending_category_pk)
    )


def _part_dict(part: Part, pending: bool) -> dict[str, Any]:
    return {'pk': part.pk, 'IPN': part.IPN or '', 'name': part.name, 'pending': pending}


def _quantity_for_response(total: Decimal) -> float:
    """Return a JSON-safe float without binary-float aggregation artifacts."""
    return float(total)


def _in_stock_queryset():
    return (
        StockItem.objects
        .filter(StockItem.IN_STOCK_FILTER)
        .select_related('part', 'location')
        .order_by('pk')
    )


def _order_ref_filter(normalized_ref: str) -> Q:
    """Exact match; header queries also match stored full refs under that header."""
    exact = Q(metadata__order_ref__iexact=normalized_ref)
    if '-' not in normalized_ref:
        return exact | Q(metadata__order_ref__istartswith=f'{normalized_ref}-')
    return exact


def _aggregate_rows(
    items: list[StockItem], pending_category_pk: int | None
) -> list[FindResultRow]:
    groups: dict[tuple[int, int, str | None], dict[str, Any]] = defaultdict(
        lambda: {'quantity': Decimal('0'), 'updated': None, 'mock': False, 'item': None}
    )

    for item in items:
        if item.location_id is None:
            continue
        meta_ref = normalize_order_ref(item.get_metadata('order_ref'))
        key = (item.location_id, item.part_id, meta_ref or None)
        bucket = groups[key]
        bucket['quantity'] += Decimal(str(item.quantity))
        bucket['item'] = item
        if item.updated:
            prev = bucket['updated']
            if prev is None or item.updated > prev:
                bucket['updated'] = item.updated
        if item.get_metadata('mock'):
            bucket['mock'] = True

    rows: list[FindResultRow] = []
    for (location_pk, part_pk, order_ref), bucket in groups.items():
        sample: StockItem = bucket['item']
        location = sample.location
        part = sample.part
        updated = bucket['updated'] or sample.updated
        rows.append(
            FindResultRow(
                location_pk=location_pk,
                location_name=location.name if location else '',
                location_path=(location.pathstring if location else '') or '',
                part_pk=part_pk,
                part_ipn=part.IPN or '',
                part_name=part.name,
                part_pending=_part_pending(part, pending_category_pk),
                order_ref=order_ref,
                quantity=_quantity_for_response(bucket['quantity']),
                updated=updated,
                mock=bucket['mock'],
            )
        )

    rows.sort(
        key=lambda row: (
            -(row.updated.timestamp() if row.updated else 0),
            row.location_name.casefold(),
            row.part_ipn.casefold(),
        )
    )
    return rows


def _rows_to_payload(rows: list[FindResultRow]) -> tuple[list[dict], bool]:
    truncated = len(rows) > FIND_RESULT_CAP
    limited = rows[:FIND_RESULT_CAP]
    payload = [
        {
            'location_pk': row.location_pk,
            'location_name': row.location_name,
            'location_path': row.location_path,
            'part_pk': row.part_pk,
            'part_ipn': row.part_ipn,
            'part_name': row.part_name,
            'part_pending': row.part_pending,
            'order_ref': row.order_ref,
            'quantity': row.quantity,
            'updated': row.updated.isoformat() if row.updated else None,
            'mock': row.mock,
        }
        for row in limited
    ]
    return payload, truncated


def execute_quick_count_find(
    search_type: str, query: str
) -> tuple[dict[str, Any], int]:
    """Run a Find query. Returns (response_body, http_status)."""
    from plugin.builtin.barcodes.shop_floor_barcode import (
        match_part_by_ipn,
        normalize_barcode,
        resolve_stock_location_by_name,
    )

    search_type = str(search_type or '').strip().lower()
    if search_type not in VALID_SEARCH_TYPES:
        return (
            {
                'error': 'invalid_search_type',
                'search_type': search_type,
                'query': query,
            },
            400,
        )

    normalized_query = normalize_barcode(query)
    if not normalized_query:
        return ({'error': 'empty_query', 'search_type': search_type, 'query': ''}, 400)

    pending_category_pk = _pending_category_pk()

    base = _in_stock_queryset()
    resolved: dict[str, Any] = {'part': None, 'location': None, 'order_ref': None}
    error: str | None = None
    location_ambiguous_message: str | None = None
    items: list[StockItem] = []

    if search_type == 'part':
        part = match_part_by_ipn(normalized_query)
        if part is None:
            error = 'part_not_found'
        else:
            pending = _part_pending(part, pending_category_pk)
            resolved['part'] = _part_dict(part, pending)
            items = list(base.filter(part_id=part.pk))

    elif search_type == 'order':
        ref = normalize_order_ref(normalized_query)
        if not ref:
            return (
                {
                    'error': 'empty_query',
                    'search_type': search_type,
                    'query': normalized_query,
                },
                400,
            )
        resolved['order_ref'] = ref
        items = list(base.filter(_order_ref_filter(ref)))

    elif search_type == 'location':
        location, loc_error = resolve_stock_location_by_name(normalized_query)
        if loc_error:
            error = 'location_ambiguous'
            location_ambiguous_message = loc_error
        elif location is None:
            error = 'location_not_found'
        elif location.structural:
            error = 'location_structural'
            resolved['location'] = {
                'pk': location.pk,
                'name': location.name,
                'path': location.pathstring or '',
            }
        else:
            resolved['location'] = {
                'pk': location.pk,
                'name': location.name,
                'path': location.pathstring or '',
            }
            items = list(base.filter(location_id=location.pk))

    rows = _aggregate_rows(items, pending_category_pk)
    if not error and not rows:
        error = 'no_stock'

    (error == 'no_stock' and search_type == 'part' and resolved.get('part')) or (
        error == 'no_stock' and search_type == 'order' and resolved.get('order_ref')
    ) or (
        error == 'no_stock' and search_type == 'location' and resolved.get('location')
    )

    results, truncated = _rows_to_payload(rows)

    body: dict[str, Any] = {
        'search_type': search_type,
        'query': normalized_query,
        'error': error,
        'resolved': resolved,
        'results': results,
        'result_count': len(results),
        'truncated': truncated,
    }
    if location_ambiguous_message:
        body['location_ambiguous_message'] = location_ambiguous_message

    return body, 200


__all__ = ['FIND_RESULT_CAP', 'execute_quick_count_find']
