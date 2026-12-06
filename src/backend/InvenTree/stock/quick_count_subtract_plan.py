"""Pure subtract planner for Quick Count (mirrors frontend quickCountSubtractPlan.ts)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime


class InsufficientStockError(Exception):
    """Raised when requested quantity exceeds available stock."""

    def __init__(self, requested: float, available: float):
        """Record requested vs available quantities for the error message."""
        super().__init__('insufficient_stock')
        self.requested = requested
        self.available = available


def normalize_order_ref(ref: str | None) -> str:
    """Normalize MO/SO reference for case-insensitive comparison."""
    return (ref or '').strip().upper()


@dataclass(frozen=True)
class SubtractLine:
    """One stock row candidate for subtract allocation."""

    pk: int
    quantity: float
    order_ref: str | None
    creation_date: datetime


@dataclass(frozen=True)
class SubtractAllocation:
    """Quantity to remove from a single stock item."""

    pk: int
    quantity: float


@dataclass(frozen=True)
class SubtractPlan:
    """Result of planning a Quick Count subtract."""

    allocations: list[SubtractAllocation]
    order_fallback: bool
    total_available: float


def _fifo_key(line: SubtractLine) -> tuple:
    return (line.creation_date, line.pk)


def plan_quick_count_subtract(
    lines: list[SubtractLine], requested_qty: float, order_ref: str
) -> SubtractPlan:
    """Allocate subtract quantity across stock lines (FIFO / MO rules)."""
    if requested_qty <= 0:
        return SubtractPlan([], False, 0.0)

    eligible = [line for line in lines if line.quantity > 0]
    total_available = sum(line.quantity for line in eligible)

    if total_available < requested_qty:
        raise InsufficientStockError(requested_qty, total_available)

    normalized = normalize_order_ref(order_ref)
    taken: dict[int, float] = {}
    remaining = requested_qty
    order_fallback = False

    def available(line: SubtractLine) -> float:
        return line.quantity - taken.get(line.pk, 0.0)

    def add_take(pk: int, qty: float) -> None:
        nonlocal remaining
        if qty <= 0:
            return
        taken[pk] = taken.get(pk, 0.0) + qty
        remaining -= qty

    if normalized:
        matches = sorted(
            [
                line
                for line in eligible
                if line.order_ref and normalize_order_ref(line.order_ref) == normalized
            ],
            key=_fifo_key,
        )
        if not matches:
            order_fallback = True
        else:
            for line in matches:
                if remaining <= 0:
                    break
                add_take(line.pk, min(remaining, available(line)))
            if remaining > 0:
                order_fallback = True

    if remaining > 0:
        pool = sorted(
            eligible,
            key=lambda line: (
                0 if not (line.order_ref or '').strip() else 1,
                *_fifo_key(line),
            ),
        )
        for line in pool:
            if remaining <= 0:
                break
            add_take(line.pk, min(remaining, available(line)))

    if remaining > 0:
        raise InsufficientStockError(requested_qty, total_available)

    allocations = [
        SubtractAllocation(pk=pk, quantity=qty) for pk, qty in taken.items() if qty > 0
    ]
    return SubtractPlan(
        allocations=allocations,
        order_fallback=bool(normalized and order_fallback),
        total_available=total_available,
    )
