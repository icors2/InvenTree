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
from stock.models import StockLocation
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


def _expand_notification_target_users(targets) -> set:
    """Resolve plugin/group/user targets to a set of user instances."""
    from users.models import Owner

    User = get_user_model()
    target_users: set = set()

    for target in targets or []:
        if target is None:
            continue
        if isinstance(target, User):
            target_users.add(target)
        elif isinstance(target, Group):
            target_users.update(
                User.objects.filter(groups__name=target.name, is_active=True)
            )
        elif isinstance(target, Owner):
            for owner in target.get_related_owners(include_group=False):
                if owner.owner and owner.owner.is_active:
                    target_users.add(owner.owner)
    return target_users


def pending_part_notification_target_exclude(actor, plugin) -> set:
    """Return users to exclude from pending-part review alerts.

    Recipients come from ``PENDING_PART_NOTIFY_GROUP`` when set (and valid),
    otherwise active superusers. The counting user is excluded when at least one
    other recipient exists so operators are not alerted for their own counts.
    When exclusion would notify nobody (typical solo superuser instance), the
    actor is included so the review still appears in the notification bell.
    """
    expanded = _expand_notification_target_users(_notification_targets(plugin))
    if not expanded:
        return set()
    others = {user for user in expanded if user.pk != actor.pk}
    if others:
        return {actor}
    return set()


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


def pending_part_review_notification_context(
    part: Part,
    *,
    user,
    ipn: str,
    _plugin,
    location_pk: int,
    quantity: float,
    order_ref: str,
) -> dict:
    """Build trigger_notification context for a pending Quick Count placeholder part."""
    title = _('Quick Count pending part')
    try:
        location_name = StockLocation.objects.get(pk=location_pk).name
    except StockLocation.DoesNotExist:
        location_name = str(location_pk)

    return {
        'name': title,
        'message': _('Unknown IPN %(ipn)s was counted and needs review') % {'ipn': ipn},
        'link': construct_absolute_url(part.get_absolute_url()),
        'part': part,
        'ipn': ipn,
        'username': user.username,
        'location_pk': location_pk,
        'location_name': location_name,
        'quantity': quantity,
        'order_ref': order_ref or '',
        'pending_parts_url': pending_parts_list_url(part.category_id),
        'template': {'html': 'email/quick_count_pending_part.html', 'subject': title},
    }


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
    context = pending_part_review_notification_context(
        part,
        user=user,
        ipn=ipn,
        _plugin=plugin,
        location_pk=location_pk,
        quantity=quantity,
        order_ref=order_ref,
    )
    return trigger_notification(
        part,
        category,
        targets=_notification_targets(plugin),
        target_exclude=pending_part_notification_target_exclude(user, plugin),
        context=context,
        check_recent=False,
    )


def _send_pending_part_review_notification_safe(
    *,
    part_pk: int,
    user_pk: int,
    ipn: str,
    location_pk: int,
    quantity: float,
    order_ref: str,
) -> None:
    """Deliver pending-part notification; failures are logged and never propagated."""
    plugin = _shop_floor_plugin()
    if plugin is None:
        return

    User = get_user_model()
    try:
        part = Part.objects.get(pk=part_pk)
        actor = User.objects.get(pk=user_pk)
    except (Part.DoesNotExist, User.DoesNotExist):
        logger.warning(
            'quick_count_pending_part_notification_skipped',
            part_pk=part_pk,
            user_pk=user_pk,
        )
        return

    try:
        notify_pending_part_review(
            part,
            user=actor,
            ipn=ipn,
            plugin=plugin,
            location_pk=location_pk,
            quantity=quantity,
            order_ref=order_ref,
        )
    except Exception:
        logger.exception(
            'quick_count_pending_part_notification_failed',
            part_pk=part_pk,
            ipn=ipn,
            user_pk=user_pk,
        )


def schedule_pending_part_review_notification(
    *,
    part: Part,
    user,
    ipn: str,
    plugin,
    location_pk: int,
    quantity: float,
    order_ref: str,
) -> bool:
    """Queue pending-part notification after the surrounding transaction commits."""
    will_attempt = bool(
        _expand_notification_target_users(_notification_targets(plugin))
    )

    transaction.on_commit(
        lambda: _send_pending_part_review_notification_safe(
            part_pk=part.pk,
            user_pk=user.pk,
            ipn=ipn,
            location_pk=location_pk,
            quantity=quantity,
            order_ref=order_ref,
        )
    )
    return will_attempt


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

    notified = schedule_pending_part_review_notification(
        part=part,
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
    'pending_part_notification_target_exclude',
    'pending_part_review_notification_context',
    'pending_parts_list_path',
    'pick_unmatched_part_ipn',
    'quick_count_add_with_pending_part',
    'schedule_pending_part_review_notification',
    'validate_pending_part_ipn',
]
