"""Read-only SQLite lookup of manufacturing orders for Quick Count autofill."""

from __future__ import annotations

import os
import sqlite3
from typing import Any

import structlog

from part.models import Part
from plugin.builtin.barcodes.placard_fields import placard_matched_part_payload
from plugin.builtin.barcodes.shop_floor_barcode_helpers import (
    match_part_by_ipn,
    normalize_barcode,
)
from users.permissions import check_user_permission

logger = structlog.get_logger('inventree')

ENV_MO_LOOKUP_DB_PATH = 'INVENTREE_MO_LOOKUP_DB_PATH'

_SQLITE_TIMEOUT_S = 2.0

_ITEM_COL = 'Item Number'
_QTY_COL = 'End QTY'

_MO_TABLES: tuple[tuple[str, str], ...] = (
    ('fab_mos_by_so', 'Manufacture Order'),
    ('routing', 'Manufacture Order'),
    ('open_mos', 'Manufacturing Order'),
    ('stk_mos', 'Manufacturing Order'),
)


def resolve_mo_lookup_db_path(plugin) -> str | None:
    """Return configured DB path, or None when lookup is disabled."""
    env_path = os.environ.get(ENV_MO_LOOKUP_DB_PATH, '').strip()
    setting_path = ''
    if plugin is not None:
        setting_path = str(
            plugin.get_setting('MO_LOOKUP_DB_PATH', backup_value='') or ''
        ).strip()
    raw = env_path or setting_path
    return raw or None


def lookup_mo_in_db(order_ref: str, db_path: str) -> dict[str, Any] | None:
    """Look up MO by exact normalized ref; never strips suffixes from ``order_ref``."""
    normalized = normalize_barcode(order_ref).upper()
    if not normalized or not db_path:
        return None

    uri = f'file:{db_path}?mode=ro'
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=_SQLITE_TIMEOUT_S)
    except (OSError, sqlite3.Error):
        return None

    try:
        with conn:
            for table, mo_col in _MO_TABLES:
                row = _query_mo_table(conn, table, mo_col, normalized)
                if row is not None:
                    return row
    except (OSError, sqlite3.Error):
        return None
    finally:
        try:
            conn.close()
        except sqlite3.Error:
            pass

    return None


def lookup_mo_for_plugin(order_ref: str, plugin) -> dict[str, Any] | None:
    """Resolve plugin DB path and look up ``order_ref`` when configured."""
    path = resolve_mo_lookup_db_path(plugin)
    if not path:
        return None
    return lookup_mo_in_db(order_ref, path)


def _query_mo_table(
    conn: sqlite3.Connection,
    table: str,
    mo_col: str,
    normalized_order_ref: str,
) -> dict[str, Any] | None:
    sql = (
        f'SELECT "{_ITEM_COL}", "{_QTY_COL}" FROM "{table}" '
        f'WHERE UPPER(TRIM("{mo_col}")) = ? LIMIT 1'
    )
    try:
        cursor = conn.execute(sql, (normalized_order_ref,))
        row = cursor.fetchone()
    except sqlite3.Error:
        return None

    if not row:
        return None

    item_raw, qty_raw = row[0], row[1]
    item_number = normalize_barcode(str(item_raw or ''))
    if not item_number:
        return None

    result: dict[str, Any] = {'item_number': item_number}
    end_qty = _positive_int(qty_raw)
    if end_qty is not None:
        result['end_qty'] = end_qty
    return result


def _positive_int(value) -> int | None:
    if value is None:
        return None
    try:
        if isinstance(value, float) and not value.is_integer():
            return None
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed > 0 else None


def enrich_scan_payload_with_mo_lookup(
    payload: dict[str, Any],
    order_ref: str,
    user,
    plugin,
) -> None:
    """Add ``part`` and/or ``qty`` from MO DB lookup; never sets errors on miss."""
    hit = lookup_mo_for_plugin(order_ref, plugin)
    if not hit:
        return

    item_number = hit.get('item_number')
    if item_number and 'part' not in payload:
        part = match_part_by_ipn(item_number)
        if part and check_user_permission(user, Part, 'view'):
            label = Part.barcode_model_type()
            payload[label] = part.format_matched_response(user=user)

    end_qty = hit.get('end_qty')
    if end_qty and end_qty > 0 and 'qty' not in payload:
        payload['qty'] = end_qty


def enrich_placard_payload_with_mo_lookup(
    payload: dict[str, Any],
    user,
    plugin,
    *,
    expect: str | None,
) -> None:
    """Autofill placard still fields from MO DB; silent on miss."""
    order_ref = payload.get('order_ref')
    if not order_ref:
        return

    hit = lookup_mo_for_plugin(order_ref, plugin)
    if not hit:
        return

    if expect in (None, 'part', 'placard') and 'part' not in payload:
        item_number = hit.get('item_number')
        if item_number:
            part = match_part_by_ipn(item_number)
            if part and check_user_permission(user, Part, 'view'):
                payload['part'] = placard_matched_part_payload(part, user)

    if (
        expect in (None, 'qty', 'placard')
        and 'qty' not in payload
        and hit.get('end_qty')
    ):
        payload['qty'] = hit['end_qty']