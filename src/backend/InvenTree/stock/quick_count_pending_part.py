"""Placeholder parts for Quick Count when a scanned IPN is not in the database."""

from __future__ import annotations

import re
from datetime import datetime, timezone

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.db import transaction
from django.utils.translation import gettext_lazy as _

import structlog

from common.notifications import trigger_notification
from InvenTree.helpers_model import construct_absolute_url
from part.models import Part, PartCategory
from plugin import registry
from stock.quick_count_service import quick_count_add

logger = structlog.get_logger('inventree')

PLUGIN_SLUG = 'shopfloorbarcode'
DEFAULT_PENDING_CATEGORY_NAME = 'Pending review'
PENDING_PART_IPN_RE = re.compile(r'^[\w.\-+/# ]+$')
PENDING_PART_IPN_MAX_LEN = 100
METADATA_FLAG = 'quick_count_pending_review'


class PendingPartIpnError(ValueError):
    """Raised when a scanned value cannot be used as a pending part IPN."""


def validate_pending_part_ipn(raw: str) -> str:
    """Return a sanitized IPN or raise InvalidPendingPartIpn."""
    if not isinstance(raw, str):
        raise PendingPartIpnError('invalid_ipn')

    ipn = raw.strip()
    if not ipn:
        raise PendingPartIpnError('invalid_ipn')
    if len(ipn) > PENDING_PART_IPN_MAX_LEN:
        raise PendingPartIpnError('ipn_too_long')
    if not PENDING_PART_IPN_RE.fullmatch(ipn):
        raise PendingPartIpnError('ipn_invalid_characters')
    return ipn


def _shop_floor_plugin():
    return registry.get_plugin(PLUGIN_SLUG, active=True)


def pending_category_name(plugin) -> str:
    return (
        str(
            plugin.get_setting(
                'PENDING_PART_CATEGORY_NAME', backup_value=DEFAULT_PENDING_CATEGORY_NAME
            )
        ).strip()
        or DEFAULT_PENDING_CATEGORY_NAME
    )


def get_or_create_pending_category(plugin) -> PartCategory:
    """Return the plugin-configured category for placeholder parts."""
    name = pending_category_name(plugin)
    category = PartCategory.objects.filter(name__iexact=name).order_by('pk').first()
    if category:
        return category
    return PartCategory.objects.create(
        name=name,
        description=_('Parts created by Quick Count for administrator review'),
    )


def pending_parts_list_path(category_pk: int) -> str:
    """Frontend route to the parts table filtered to the pending category."""
    return f'/part?category={category_pk}&cascade=true'


def pending_parts_list_url(category_pk: int) -> str:
    return construct_absolute_url(pending_parts_list_path(category_pk))


def find_pending_placeholder(ipn: str, category: PartCategory) -> Part | None:
    """Reuse an existing placeholder in the pending category (case-insensitive IPN)."""
    return (
        Part.objects.filter(category=category, IPN__iexact=ipn).order_by('pk').first()
    )


def _notification_targets(plugin) -> list:
    group_name = str(plugin.get_setting('PENDING_PART_NOTIFY_GROUP', backup_value=''))
    group_name = group_name.strip()
    if group_name:
        group = Group.objects.filter(name=group_name).first()
        if group:
            return [group]
        logger.warning(
            'shopfloorbarcode: PENDING_PART_NOTIFY_GROUP not found: %s', group_name
        )

    User = get_user_model()
    return list(User.objects.filter(is_active=True, is_superuser=True))


def _record_pending_metadata(
    part: Part,
    *,
    user,
    location_pk: int,
    order_ref: str,
    quantity: float,
    source: str,
    created: bool,
) -> None:
    now = datetime.now(timezone.utc).isoformat()
    part.set_metadata(METADATA_FLAG, True)
    part.set_metadata('quick_count_pending_review_at', now)
    part.set_metadata('quick_count_pending_review_by', user.username)
    part.set_metadata('quick_count_pending_last_location', str(location_pk))
    if order_ref:
        part.set_metadata('quick_count_pending_last_order_ref', order_ref)
    part.set_metadata('quick_count_pending_last_quantity', str(quantity))
    part.set_metadata('quick_count_pending_source', source)
    if created:
        part.set_metadata('quick_count_pending_created', True)


def notify_pending_part_review(
    part: Part,
    *,
    user,
    ipn: str,
    plugin,
    location_pk: int,
    quantity: float,
    order_ref: str,
) -> bool:
    """Notify administrators; returns True when trigger_notification reports delivery."""
    category = 'shopfloorbarcode.pending_part_review'
    context = {
        'name': _('Quick Count pending part'),
        'message': _('Unknown IPN %(ipn)s was counted and needs review') % {'ipn': ipn},
        'link': construct_absolute_url(part.get_absolute_url()),
        'ipn': ipn,
        'username': user.username,
        'location_pk': location_pk,
        'quantity': quantity,
        'order_ref': order_ref or '',
        'pending_parts_url': pending_parts_list_url(part.category_id),
        'template': {'subject': _('Quick Count pending part'), 'html': ''},
    }
    return trigger_notification(
        part,
        category,
        targets=_notification_targets(plugin),
        target_exclude=user,
        context=context,
        check_recent=False,
    )


@transaction.atomic
def quick_count_add_with_pending_part(
    *,
    user,
    ipn: str,
    location_pk: int,
    quantity: float,
    order_ref: str = '',
    notes: str = '',
    source: str = 'quick_count',
) -> dict:
    """Create or reuse a placeholder part, then add stock in one transaction."""
    sanitized = validate_pending_part_ipn(ipn)
    plugin = _shop_floor_plugin()
    if plugin is None:
        raise RuntimeError('plugin_unavailable')

    category = get_or_create_pending_category(plugin)
    existing = find_pending_placeholder(sanitized, category)
    created = existing is None

    if created:
        part = Part.objects.create(
            name=sanitized,
            IPN=sanitized,
            category=category,
            description=_('Pending Quick Count review for scanned IPN'),
            purchaseable=True,
            salable=False,
            active=True,
        )
        logger.info(
            'quick_count_pending_part_created',
            ipn=sanitized,
            part_pk=part.pk,
            user=user.username,
        )
    else:
        part = existing
        logger.info(
            'quick_count_pending_part_reused',
            ipn=sanitized,
            part_pk=part.pk,
            user=user.username,
        )

    _record_pending_metadata(
        part,
        user=user,
        location_pk=location_pk,
        order_ref=order_ref,
        quantity=quantity,
        source=source,
        created=created,
    )

    add_result = quick_count_add(
        user=user,
        part_pk=part.pk,
        location_pk=location_pk,
        quantity=quantity,
        order_ref=order_ref,
        notes=notes,
    )

    notified = notify_pending_part_review(
        part,
        user=user,
        ipn=sanitized,
        plugin=plugin,
        location_pk=location_pk,
        quantity=quantity,
        order_ref=order_ref,
    )

    part_payload = part.format_matched_response(user=user)
    return {
        **add_result,
        'pending': True,
        'pending_part_created': created,
        'pending_part_ipn': sanitized,
        'part': part_payload,
        'pending_category_pk': category.pk,
        'pending_parts_url': pending_parts_list_path(category.pk),
        'notification_sent': notified,
        'pending_metadata_snapshot': {
            'flag': METADATA_FLAG,
            'ipn': sanitized,
            'location': location_pk,
            'order_ref': order_ref,
            'quantity': quantity,
            'source': source,
        },
    }


def pick_unmatched_part_ipn(texts: list[str], order_regex: str) -> str | None:
    """Pick the first barcode that looks like a part IPN but does not match a Part."""
    from plugin.builtin.barcodes.shop_floor_barcode import (
        match_part_by_ipn,
        matches_order_ref,
        normalize_barcode,
        resolve_stock_location_by_name,
    )

    for text in texts:
        if matches_order_ref(text, order_regex):
            continue
        location, loc_error = resolve_stock_location_by_name(text)
        if location or loc_error:
            continue
        if match_part_by_ipn(text):
            continue
        try:
            return validate_pending_part_ipn(normalize_barcode(text))
        except PendingPartIpnError:
            continue
    return None


__all__ = [
    'METADATA_FLAG',
    'PendingPartIpnError',
    'get_or_create_pending_category',
    'notify_pending_part_review',
    'pending_parts_list_path',
    'pick_unmatched_part_ipn',
    'quick_count_add_with_pending_part',
    'validate_pending_part_ipn',
]
