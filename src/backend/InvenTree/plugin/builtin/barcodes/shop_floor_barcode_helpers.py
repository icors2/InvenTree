"""Shared shop-floor barcode helpers (no plugin module imports)."""

from __future__ import annotations

import re

from django.utils.translation import gettext_lazy as _

import structlog

from part.models import Part
from stock.models import StockLocation

logger = structlog.get_logger('inventree')

DEFAULT_ORDER_REF_REGEX = r'^[A-Z]{2,8}\d{6,7}-\d{3}(?:-\d{2,4})?$'


def normalize_barcode(barcode_data: str) -> str:
    """Return trimmed barcode text, or empty string if not usable."""
    if not isinstance(barcode_data, str):
        return ''

    data = barcode_data.strip()
    return data.strip('*')


def match_part_by_ipn(barcode_data: str) -> Part | None:
    """Match a Part by IPN (case-insensitive, trimmed)."""
    data = normalize_barcode(barcode_data)

    if not data:
        return None

    matches = Part.objects.filter(IPN__iexact=data)

    if not matches.exists():
        return None

    if exact := matches.filter(IPN=data).order_by('pk').first():
        return exact

    return matches.order_by('pk').first()


def order_ref_pattern(regex: str) -> re.Pattern[str] | None:
    """Compile the order reference regex, or None if invalid."""
    if not regex:
        return None

    try:
        return re.compile(regex)
    except re.error:
        logger.warning('ShopFloorBarcodePlugin: invalid ORDER_REF_REGEX: %s', regex)
        return None


def resolve_stock_location_by_name(
    barcode_data: str,
) -> tuple[StockLocation | None, str | None]:
    """Match a stock location by its ``name`` field (trimmed, case-insensitive)."""
    data = normalize_barcode(barcode_data)

    if not data:
        return None, None

    matches = StockLocation.objects.filter(name__iexact=data)

    if not matches.exists():
        return None, None

    if matches.count() == 1:
        return matches.first(), None

    exact = matches.filter(name=data).order_by('pk')
    if exact.count() == 1:
        return exact.first(), None

    return None, _('Multiple stock locations match this name')


def matches_order_ref(barcode_data: str, regex: str) -> bool:
    """Return True if trimmed barcode data matches the order reference pattern."""
    data = normalize_barcode(barcode_data).upper()

    if not data:
        return False

    pattern = order_ref_pattern(regex)
    if pattern is None:
        return False

    return pattern.fullmatch(data) is not None
