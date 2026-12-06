"""Server-side Quick Count add/subtract (transactional, concurrency-safe)."""

from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.db.models import Q

from audit.helpers import write_batched
from InvenTree.tasks import batch_offload_tasks
from part.models import Part
from plugin.base.event.events import batch_events
from stock.models import StockItem, StockLocation
from stock.quick_count_subtract_plan import (
    InsufficientStockError,
    SubtractLine,
    normalize_order_ref,
    plan_quick_count_subtract,
)
from stock.serializers import validate_allocation_boundary


def _non_serialized_filter():
    return Q(serial__isnull=True) | Q(serial='')


def _load_locked_candidates(part_pk: int, location_pk: int) -> list[StockItem]:
    """Return non-serialized stock rows at part+location, locked in pk order."""
    return list(
        StockItem.objects
        .select_for_update()
        .filter(part_id=part_pk, location_id=location_pk, quantity__gt=0)
        .filter(_non_serialized_filter())
        .order_by('pk')
    )


def _load_locked_for_add(part_pk: int, location_pk: int) -> list[StockItem]:
    """Rows used for add-consolidation matching (includes zero-qty at location)."""
    return list(
        StockItem.objects
        .select_for_update()
        .filter(part_id=part_pk, location_id=location_pk)
        .filter(_non_serialized_filter())
        .order_by('pk')
    )


def find_quick_count_add_target(
    items: list[StockItem], order_ref: str
) -> StockItem | None:
    """Match add target using the same rules as the Quick Count UI."""
    normalized = normalize_order_ref(order_ref)
    in_stock = [item for item in items if item.quantity > 0]

    def meta_ref(item: StockItem) -> str:
        return normalize_order_ref(item.get_metadata('order_ref'))

    exact = [item for item in in_stock if normalized and meta_ref(item) == normalized]
    if exact:
        return sorted(exact, key=lambda row: (row.creation_date, row.pk))[0]

    empty = [item for item in in_stock if not meta_ref(item)]
    if normalized and len(empty) == 1:
        return empty[0]
    if not normalized and len(empty) == 1:
        return empty[0]
    return None


def _apply_order_ref_metadata(item: StockItem, order_ref: str) -> None:
    normalized = normalize_order_ref(order_ref)
    if normalized:
        item.set_metadata('order_ref', normalized)


def _subtract_lines(items: list[StockItem]) -> list[SubtractLine]:
    return [
        SubtractLine(
            pk=item.pk,
            quantity=float(item.quantity),
            order_ref=item.get_metadata('order_ref'),
            creation_date=item.creation_date,
        )
        for item in items
    ]


@transaction.atomic
def quick_count_add(
    *,
    user,
    part_pk: int,
    location_pk: int,
    quantity: float,
    order_ref: str = '',
    notes: str = '',
) -> dict:
    """Add stock for Quick Count; metadata is written in the same transaction."""
    if quantity <= 0:
        raise ValueError('invalid_quantity')

    part = Part.objects.get(pk=part_pk)
    StockLocation.objects.get(pk=location_pk)

    locked = _load_locked_for_add(part_pk, location_pk)
    target = find_quick_count_add_target(locked, order_ref)

    action = 'added'
    with batch_events(), write_batched(), batch_offload_tasks():
        if target is not None:
            stock_item = target
            if not stock_item.add_stock(quantity, user, notes=notes):
                raise RuntimeError('add_failed')
            _apply_order_ref_metadata(stock_item, order_ref)
        else:
            stock_item = StockItem.objects.create(
                part=part, location_id=location_pk, quantity=0
            )
            stock_item = (
                StockItem.objects.select_for_update().filter(pk=stock_item.pk).first()
            )
            if stock_item is None or not stock_item.add_stock(
                quantity, user, notes=notes
            ):
                raise RuntimeError('create_failed')
            _apply_order_ref_metadata(stock_item, order_ref)
            action = 'created'

    return {
        'action': action,
        'stock_item_pk': stock_item.pk,
        'order_ref': normalize_order_ref(order_ref) or None,
    }


@transaction.atomic
def quick_count_subtract(
    *,
    user,
    part_pk: int,
    location_pk: int,
    quantity: float,
    order_ref: str = '',
    notes: str = '',
) -> dict:
    """Plan and remove stock atomically with row locks."""
    if quantity <= 0:
        raise ValueError('invalid_quantity')

    Part.objects.get(pk=part_pk)
    StockLocation.objects.get(pk=location_pk)

    items = _load_locked_candidates(part_pk, location_pk)
    plan = plan_quick_count_subtract(_subtract_lines(items), quantity, order_ref)

    by_pk = {item.pk: item for item in items}
    allocation_list = sorted(plan.allocations, key=lambda row: row.pk)
    allocated = StockItem.bulk_allocation_count(items)

    with batch_events(), write_batched(), batch_offload_tasks():
        removals: list[dict] = []
        for alloc in allocation_list:
            stock_item = by_pk[alloc.pk]
            qty = Decimal(str(alloc.quantity))
            validate_allocation_boundary(
                qty, stock_item.quantity, allocated.get(stock_item.pk, 0)
            )
            if not stock_item.take_stock(float(qty), user, notes=notes):
                raise RuntimeError('remove_failed')
            removals.append({'pk': stock_item.pk, 'quantity': float(qty)})

    return {
        'order_fallback': plan.order_fallback,
        'allocations': removals,
        'total_available': plan.total_available,
    }


__all__ = [
    'InsufficientStockError',
    'find_quick_count_add_target',
    'quick_count_add',
    'quick_count_subtract',
]
