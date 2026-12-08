"""Quick Count Move Location — transfer all in-stock rows at a source bin."""

from __future__ import annotations

from collections import defaultdict
from decimal import Decimal
from typing import Any

from django.db import transaction
from django.db.models import Count

from audit.helpers import write_batched
from InvenTree.tasks import batch_offload_tasks
from part.models import Part
from plugin.base.event.events import batch_events
from stock.models import StockItem, StockLocation
from stock.quick_count_subtract_plan import normalize_order_ref

MOVE_NOTES = 'Quick Count move location'


class QuickCountMoveLocationError(Exception):
    """Structured error for move-location preview or commit."""

    def __init__(
        self, code: str, *, status: int = 400, extra: dict[str, Any] | None = None
    ):
        """Attach HTTP status and optional response fields to ``code``."""
        super().__init__(code)
        self.code = code
        self.status = status
        self.extra = extra or {}


def _location_payload(location: StockLocation) -> dict[str, Any]:
    return {'pk': location.pk, 'name': location.name, 'path': location.pathstring or ''}


def _in_stock_at_location(location_pk: int):
    return (
        StockItem.objects
        .filter(location_id=location_pk)
        .filter(StockItem.IN_STOCK_FILTER)
        .select_related('part', 'location')
        .order_by('pk')
    )


def _child_locations_with_stock(source: StockLocation) -> list[dict[str, Any]]:
    """Summarize descendant locations that hold in-stock items (not moved by default)."""
    descendants = source.get_descendants(include_self=False)
    if not descendants.exists():
        return []

    rows = (
        StockItem.objects
        .filter(location__in=descendants)
        .filter(StockItem.IN_STOCK_FILTER)
        .values('location_id', 'location__name', 'location__pathstring')
        .annotate(item_count=Count('pk'), part_count=Count('part_id', distinct=True))
        .order_by('location__name')
    )

    return [
        {
            'pk': row['location_id'],
            'name': row['location__name'] or '',
            'path': row['location__pathstring'] or '',
            'stock_row_count': row['item_count'],
            'part_count': row['part_count'],
        }
        for row in rows
    ]


def _items_payload(items: list[StockItem]) -> list[dict[str, Any]]:
    payload: list[dict[str, Any]] = []
    for item in items:
        part: Part = item.part
        order_ref = normalize_order_ref(item.get_metadata('order_ref')) or None
        payload.append({
            'stock_item_pk': item.pk,
            'part_pk': part.pk,
            'part_ipn': part.IPN or '',
            'part_name': part.name,
            'quantity': float(item.quantity),
            'order_ref': order_ref,
        })
    return payload


def _aggregate_part_quantities(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    totals: dict[tuple[int, str | None], dict[str, Any]] = defaultdict(
        lambda: {'quantity': Decimal('0'), 'part_ipn': '', 'part_name': ''}
    )
    for row in items:
        key = (row['part_pk'], row.get('order_ref'))
        bucket = totals[key]
        bucket['part_pk'] = row['part_pk']
        bucket['part_ipn'] = row['part_ipn']
        bucket['part_name'] = row['part_name']
        bucket['order_ref'] = row.get('order_ref')
        bucket['quantity'] += Decimal(str(row['quantity']))

    grouped = [
        {
            'part_pk': bucket['part_pk'],
            'part_ipn': bucket['part_ipn'],
            'part_name': bucket['part_name'],
            'order_ref': bucket.get('order_ref'),
            'quantity': float(bucket['quantity']),
        }
        for bucket in totals.values()
    ]
    grouped.sort(
        key=lambda row: (row['part_ipn'].casefold(), row['part_name'].casefold())
    )
    return grouped


def _load_locations(
    source_pk: int, destination_pk: int
) -> tuple[StockLocation, StockLocation]:
    try:
        source = StockLocation.objects.get(pk=source_pk)
    except StockLocation.DoesNotExist as exc:
        raise QuickCountMoveLocationError('source_not_found', status=404) from exc

    try:
        destination = StockLocation.objects.get(pk=destination_pk)
    except StockLocation.DoesNotExist as exc:
        raise QuickCountMoveLocationError('destination_not_found', status=404) from exc

    if source.pk == destination.pk:
        raise QuickCountMoveLocationError('same_location')

    if destination.structural:
        raise QuickCountMoveLocationError('destination_structural')

    return source, destination


def preview_quick_count_move_location(
    source_pk: int, destination_pk: int
) -> dict[str, Any]:
    """Return move plan without changing stock."""
    source, destination = _load_locations(source_pk, destination_pk)

    items = list(_in_stock_at_location(source.pk))
    child_locations = _child_locations_with_stock(source)
    item_rows = _items_payload(items)

    body: dict[str, Any] = {
        'source': _location_payload(source),
        'destination': _location_payload(destination),
        'items': item_rows,
        'stock_row_count': len(item_rows),
        'part_summary': _aggregate_part_quantities(item_rows),
        'distinct_part_count': len({row['part_pk'] for row in item_rows}),
        'child_locations_with_stock': child_locations,
    }

    if source.structural and not item_rows:
        body['source_structural'] = True

    if not item_rows:
        extra = dict(body)
        raise QuickCountMoveLocationError('empty_source', extra=extra)

    return body


@transaction.atomic
def execute_quick_count_move_location(
    *, user, source_pk: int, destination_pk: int, notes: str = ''
) -> dict[str, Any]:
    """Move every in-stock row directly in source to destination (atomic)."""
    preview = preview_quick_count_move_location(source_pk, destination_pk)
    source = StockLocation.objects.select_for_update().get(pk=source_pk)
    destination = StockLocation.objects.get(pk=destination_pk)

    move_notes = (notes or '').strip() or MOVE_NOTES

    pks = [row['stock_item_pk'] for row in preview['items']]
    locked = list(
        StockItem.objects.select_for_update().filter(pk__in=pks).order_by('pk')
    )
    if len(locked) != len(pks):
        raise QuickCountMoveLocationError('stock_changed', status=409)

    moved: list[dict[str, Any]] = []
    with batch_events(), write_batched(), batch_offload_tasks():
        for stock_item in locked:
            if stock_item.location_id != source.pk:
                raise QuickCountMoveLocationError('stock_changed', status=409)
            qty_before = float(stock_item.quantity)
            if not stock_item.move(destination, move_notes, user):
                raise QuickCountMoveLocationError('move_failed', status=500)
            moved.append({
                'stock_item_pk': stock_item.pk,
                'part_pk': stock_item.part_id,
                'quantity': qty_before,
            })

    return {
        'source': preview['source'],
        'destination': preview['destination'],
        'moved_stock_row_count': len(moved),
        'distinct_part_count': preview['distinct_part_count'],
        'part_summary': preview['part_summary'],
    }


__all__ = [
    'QuickCountMoveLocationError',
    'execute_quick_count_move_location',
    'preview_quick_count_move_location',
]
