"""Shop floor barcode plugin for cycle counts.

Matches placard barcodes used on the shop floor:

- Part barcodes: plain item numbers equal to the Part IPN (case-insensitive).
- Order barcodes: manufacturing/sales order line references (configurable regex).
"""

from __future__ import annotations

import json
import re
import time

from django.contrib.auth.decorators import login_required
from django.http import JsonResponse
from django.urls import path
from django.utils.decorators import method_decorator
from django.utils.translation import gettext_lazy as _
from django.views import View

import structlog

from part.models import Part
from plugin import InvenTreePlugin, registry
from plugin.builtin.barcodes.placard_fields import apply_parsed_placard_qr_to_payload
from plugin.builtin.barcodes.placard_ocr import ocr_placard_image_bytes
from plugin.builtin.barcodes.placard_qr import parse_structured_placard_qr
from plugin.builtin.barcodes.snap_debug_capture import save_snap_debug_capture
from plugin.mixins import BarcodeMixin, SettingsMixin, UrlsMixin
from stock.models import StockItem, StockLocation
from stock.quick_count_find import execute_quick_count_find
from stock.quick_count_move_location import (
    QuickCountMoveLocationError,
    execute_quick_count_move_location,
    preview_quick_count_move_location,
)
from stock.quick_count_pending_part import (
    PendingPartIpnError,
    get_or_create_pending_category,
    pending_parts_list_path,
    quick_count_add_with_pending_part,
    validate_pending_part_ipn,
)
from stock.quick_count_service import (
    InsufficientStockError,
    quick_count_add,
    quick_count_subtract,
)
from users.permissions import check_user_permission

logger = structlog.get_logger('inventree')

DEFAULT_ORDER_REF_REGEX = r'^[A-Z]{2,8}\d{6,7}-\d{3}(?:-\d{2,4})?$'


def normalize_barcode(barcode_data: str) -> str:
    """Return trimmed barcode text, or empty string if not usable."""
    if not isinstance(barcode_data, str):
        return ''

    data = barcode_data.strip()
    # Code 39 start/stop characters from some scanners
    return data.strip('*')


def match_part_by_ipn(barcode_data: str) -> Part | None:
    """Match a Part by IPN (case-insensitive, trimmed).

    When multiple parts share the same IPN (ignoring case), prefer an exact
    case match. Otherwise return the lowest primary key without raising.
    """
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
    """Match a stock location by its ``name`` field (trimmed, case-insensitive).

    Returns:
        (location, error): A unique match, no match (``None``, ``None``), or an
        ambiguity error (``None``, message) when multiple locations share the
        name ignoring case and there is no single exact-case match.
    """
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


class ShopFloorBarcodePlacardOcrView(View):
    """POST a still frame; return parsed placard quantity when Tesseract is available."""

    http_method_names = ['post']

    @method_decorator(login_required)
    def dispatch(self, request, *args, **kwargs):
        """Require a logged-in session for placard OCR uploads."""
        return super().dispatch(request, *args, **kwargs)

    def post(self, request, *args, **kwargs):
        """Accept a JPEG frame and return parsed ``qty`` when found."""
        if not request.user.is_authenticated:
            return JsonResponse({}, status=401)

        if not check_user_permission(request.user, StockItem, 'view'):
            return JsonResponse({}, status=403)

        upload = request.FILES.get('image')
        if not upload:
            return JsonResponse({})

        data = upload.read(6 * 1024 * 1024)
        content_type = getattr(upload, 'content_type', None)
        plugin = registry.get_plugin('shopfloorbarcode')

        from plugin.builtin.barcodes.placard_read import shrink_placard_upload_bytes

        ocr_bytes = shrink_placard_upload_bytes(data)

        started = time.perf_counter()
        qty, raw_text = ocr_placard_image_bytes(ocr_bytes)
        timing_ms = (time.perf_counter() - started) * 1000

        payload: dict = {}
        if raw_text:
            payload['raw_text'] = raw_text
        if qty is not None:
            payload['qty'] = qty

        save_snap_debug_capture(
            plugin=plugin,
            request=request,
            endpoint='ocr-qty',
            image_bytes=data,
            content_type=content_type,
            parse_result=payload,
            timing_ms=timing_ms,
            request_meta={},
        )

        return JsonResponse(payload)


class ShopFloorBarcodeReadPlacardView(View):
    """POST a placard still; decode barcodes (zxing-cpp) and QTY (Tesseract)."""

    http_method_names = ['post']

    @method_decorator(login_required)
    def dispatch(self, request, *args, **kwargs):
        """Require a logged-in session for placard still uploads."""
        return super().dispatch(request, *args, **kwargs)

    def post(self, request, *args, **kwargs):
        """Process image in memory and return routed placard fields."""
        if not request.user.is_authenticated:
            return JsonResponse({}, status=401)

        if not check_user_permission(request.user, StockItem, 'view'):
            return JsonResponse({}, status=403)

        upload = request.FILES.get('image')
        if not upload:
            return JsonResponse({})

        from plugin.builtin.barcodes.placard_read import (
            MAX_IMAGE_BYTES,
            read_placard_still,
        )

        data = upload.read(MAX_IMAGE_BYTES)
        content_type = getattr(upload, 'content_type', None)

        order_regex = DEFAULT_ORDER_REF_REGEX
        ocr_fallback = True
        plugin = registry.get_plugin('shopfloorbarcode')
        if plugin is not None:
            order_regex = str(
                plugin.get_setting(
                    'ORDER_REF_REGEX', backup_value=DEFAULT_ORDER_REF_REGEX
                )
            )
            ocr_fallback = bool(plugin.get_setting('PLACARD_OCR_FALLBACK', True))

        expect = (request.POST.get('expect') or '').strip().lower() or None
        crop_retry = (request.POST.get('crop_retry') or '').lower() in (
            '1',
            'true',
            'yes',
        )
        crop = None
        try:
            crop = {
                'left': float(request.POST.get('crop_left', 0)),
                'top': float(request.POST.get('crop_top', 0)),
                'right': float(request.POST.get('crop_right', 1)),
                'bottom': float(request.POST.get('crop_bottom', 1)),
            }
        except (TypeError, ValueError):
            crop = None

        started = time.perf_counter()
        payload = read_placard_still(
            data,
            request.user,
            order_regex,
            crop=crop,
            expect=expect,
            crop_retry=crop_retry,
            ocr_fallback=ocr_fallback,
        )
        timing_ms = (time.perf_counter() - started) * 1000

        save_snap_debug_capture(
            plugin=plugin,
            request=request,
            endpoint='read-placard',
            image_bytes=data,
            content_type=content_type,
            parse_result=payload,
            timing_ms=timing_ms,
            request_meta={'expect': expect, 'crop': crop, 'crop_retry': crop_retry},
        )

        return JsonResponse(payload)


class ShopFloorQuickCountView(View):
    """Atomic Quick Count add/subtract for shop-floor operators."""

    http_method_names = ['post']

    @method_decorator(login_required)
    def dispatch(self, request, *args, **kwargs):
        """Require a logged-in session."""
        return super().dispatch(request, *args, **kwargs)

    def post(self, request, *args, **kwargs):
        """Apply add or subtract for one part at one location."""
        if not request.user.is_authenticated:
            return JsonResponse({'error': 'authentication_required'}, status=401)

        try:
            body = json.loads(request.body.decode() or '{}')
        except (json.JSONDecodeError, UnicodeDecodeError):
            return JsonResponse({'error': 'invalid_json'}, status=400)

        mode = str(body.get('mode', '')).strip().lower()
        if mode not in ('add', 'subtract'):
            return JsonResponse({'error': 'invalid_mode'}, status=400)

        create_pending_part = bool(body.get('create_pending_part'))
        pending_part_ipn = str(
            body.get('pending_part_ipn') or body.get('part_ipn') or ''
        ).strip()

        try:
            location_pk = int(body.get('location'))
            quantity = float(body.get('quantity'))
        except (TypeError, ValueError):
            return JsonResponse({'error': 'invalid_parameters'}, status=400)

        part_pk = body.get('part')
        if part_pk is not None and not create_pending_part:
            try:
                part_pk = int(part_pk)
            except (TypeError, ValueError):
                return JsonResponse({'error': 'invalid_parameters'}, status=400)

        order_ref = str(body.get('order_ref') or '')
        notes = str(body.get('notes') or '')
        source = str(body.get('source') or 'quick_count').strip() or 'quick_count'

        if create_pending_part:
            if mode != 'add':
                return JsonResponse({'error': 'pending_part_add_only'}, status=400)
            if part_pk is not None:
                return JsonResponse({'error': 'pending_part_conflict'}, status=400)
            if not (
                check_user_permission(request.user, StockItem, 'add')
                or check_user_permission(request.user, StockItem, 'change')
            ):
                return JsonResponse({'error': 'permission_denied'}, status=403)
            try:
                validate_pending_part_ipn(pending_part_ipn)
            except PendingPartIpnError as exc:
                code = str(exc) if str(exc) else 'invalid_ipn'
                return JsonResponse({'error': code}, status=400)
            try:
                result = quick_count_add_with_pending_part(
                    user=request.user,
                    ipn=pending_part_ipn,
                    location_pk=location_pk,
                    quantity=quantity,
                    order_ref=order_ref,
                    notes=notes,
                    source=source,
                )
            except ValueError:
                return JsonResponse({'error': 'invalid_quantity'}, status=400)
            except StockLocation.DoesNotExist:
                return JsonResponse({'error': 'location_not_found'}, status=404)
            logger.info(
                'quick_count_pending_part_committed',
                ipn=pending_part_ipn,
                user=request.user.username,
                location_pk=location_pk,
                quantity=quantity,
            )
            return JsonResponse(result)

        if part_pk is None:
            return JsonResponse({'error': 'invalid_parameters'}, status=400)

        if mode == 'add':
            if not (
                check_user_permission(request.user, StockItem, 'add')
                or check_user_permission(request.user, StockItem, 'change')
            ):
                return JsonResponse({'error': 'permission_denied'}, status=403)
            try:
                result = quick_count_add(
                    user=request.user,
                    part_pk=part_pk,
                    location_pk=location_pk,
                    quantity=quantity,
                    order_ref=order_ref,
                    notes=notes,
                )
            except ValueError:
                return JsonResponse({'error': 'invalid_quantity'}, status=400)
            except Part.DoesNotExist:
                return JsonResponse({'error': 'part_not_found'}, status=404)
            except StockLocation.DoesNotExist:
                return JsonResponse({'error': 'location_not_found'}, status=404)
            return JsonResponse(result)

        if not check_user_permission(request.user, StockItem, 'change'):
            return JsonResponse({'error': 'permission_denied'}, status=403)
        try:
            result = quick_count_subtract(
                user=request.user,
                part_pk=part_pk,
                location_pk=location_pk,
                quantity=quantity,
                order_ref=order_ref,
                notes=notes,
            )
        except InsufficientStockError as exc:
            return JsonResponse(
                {
                    'error': 'insufficient_stock',
                    'requested': exc.requested,
                    'available': exc.available,
                },
                status=400,
            )
        except ValueError:
            return JsonResponse({'error': 'invalid_quantity'}, status=400)
        except StockLocation.DoesNotExist:
            return JsonResponse({'error': 'location_not_found'}, status=404)
        return JsonResponse(result)


def _parse_move_location_body(request) -> tuple[int | None, int | None, str]:
    try:
        body = json.loads(request.body.decode() or '{}')
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None, None, ''

    if not isinstance(body, dict):
        return None, None, ''

    notes = str(body.get('notes') or '')
    try:
        source_pk = int(body['source'])
        destination_pk = int(body['destination'])
    except (KeyError, TypeError, ValueError):
        return None, None, notes

    return source_pk, destination_pk, notes


def _move_location_permission_denied(user) -> bool:
    return not (
        check_user_permission(user, StockItem, 'view')
        and check_user_permission(user, StockLocation, 'view')
        and check_user_permission(user, Part, 'view')
    )


class ShopFloorMoveLocationPreviewView(View):
    """Preview stock that would move from source to destination."""

    http_method_names = ['post']

    @method_decorator(login_required)
    def dispatch(self, request, *args, **kwargs):
        """Require a logged-in session."""
        return super().dispatch(request, *args, **kwargs)

    def post(self, request, *args, **kwargs):
        """Return confirmation payload without transferring stock."""
        if not request.user.is_authenticated:
            return JsonResponse({'error': 'authentication_required'}, status=401)

        if _move_location_permission_denied(request.user):
            return JsonResponse({'error': 'permission_denied'}, status=403)

        source_pk, destination_pk, _notes = _parse_move_location_body(request)
        if source_pk is None or destination_pk is None:
            return JsonResponse({'error': 'invalid_parameters'}, status=400)

        try:
            body = preview_quick_count_move_location(source_pk, destination_pk)
        except QuickCountMoveLocationError as exc:
            payload = {'error': exc.code, **exc.extra}
            return JsonResponse(payload, status=exc.status)

        return JsonResponse(body)


class ShopFloorMoveLocationView(View):
    """Move all in-stock rows directly in the source location."""

    http_method_names = ['post']

    @method_decorator(login_required)
    def dispatch(self, request, *args, **kwargs):
        """Require a logged-in session."""
        return super().dispatch(request, *args, **kwargs)

    def post(self, request, *args, **kwargs):
        """Transfer stock after operator confirmation."""
        if not request.user.is_authenticated:
            return JsonResponse({'error': 'authentication_required'}, status=401)

        if not check_user_permission(request.user, StockItem, 'change'):
            return JsonResponse({'error': 'permission_denied'}, status=403)

        if _move_location_permission_denied(request.user):
            return JsonResponse({'error': 'permission_denied'}, status=403)

        source_pk, destination_pk, notes = _parse_move_location_body(request)
        if source_pk is None or destination_pk is None:
            return JsonResponse({'error': 'invalid_parameters'}, status=400)

        try:
            result = execute_quick_count_move_location(
                user=request.user,
                source_pk=source_pk,
                destination_pk=destination_pk,
                notes=notes,
            )
        except QuickCountMoveLocationError as exc:
            payload = {'error': exc.code, **exc.extra}
            return JsonResponse(payload, status=exc.status)

        logger.info(
            'quick_count_move_location',
            user=request.user.username,
            source_pk=source_pk,
            destination_pk=destination_pk,
            moved=result.get('moved_stock_row_count'),
        )
        return JsonResponse(result)


class ShopFloorFindView(View):
    """Read-only Quick Count Find: list in-stock rows by part, MO/SO, or location."""

    http_method_names = ['post']

    @method_decorator(login_required)
    def dispatch(self, request, *args, **kwargs):
        """Require a logged-in session."""
        return super().dispatch(request, *args, **kwargs)

    def post(self, request, *args, **kwargs):
        """Resolve a Find query and return grouped in-stock rows."""
        if not request.user.is_authenticated:
            return JsonResponse({'error': 'authentication_required'}, status=401)

        if not (
            check_user_permission(request.user, StockItem, 'view')
            and check_user_permission(request.user, Part, 'view')
            and check_user_permission(request.user, StockLocation, 'view')
        ):
            return JsonResponse({'error': 'permission_denied'}, status=403)

        try:
            body = json.loads(request.body.decode() or '{}')
        except (json.JSONDecodeError, UnicodeDecodeError):
            return JsonResponse({'error': 'invalid_json'}, status=400)

        if not isinstance(body, dict):
            return JsonResponse({'error': 'invalid_json'}, status=400)

        search_type = body.get('search_type', '')
        query = str(body.get('query') or '')

        payload, status = execute_quick_count_find(search_type, query)
        return JsonResponse(payload, status=status)


class ShopFloorPendingPartsView(View):
    """Return the parts-list filter for placeholder parts awaiting review."""

    http_method_names = ['get']

    @method_decorator(login_required)
    def dispatch(self, request, *args, **kwargs):
        """Require a logged-in session."""
        return super().dispatch(request, *args, **kwargs)

    def get(self, request, *args, **kwargs):
        """Return pending-review category filter metadata for administrators."""
        if not check_user_permission(request.user, Part, 'view'):
            return JsonResponse({'error': 'permission_denied'}, status=403)

        plugin = registry.get_plugin('shopfloorbarcode', active=True)
        if plugin is None:
            return JsonResponse({'error': 'plugin_unavailable'}, status=503)

        category = get_or_create_pending_category(plugin)
        return JsonResponse({
            'category_pk': category.pk,
            'category_name': category.name,
            'pending_parts_url': pending_parts_list_path(category.pk),
        })


class ShopFloorBarcodePlugin(BarcodeMixin, SettingsMixin, UrlsMixin, InvenTreePlugin):
    """Barcode plugin for shop-floor placard part IPNs and order references."""

    NAME = 'ShopFloorBarcodePlugin'
    SLUG = 'shopfloorbarcode'
    TITLE = _('Shop Floor Placard Barcodes')
    DESCRIPTION = _(
        'Match part IPN barcodes, stock location name labels, and '
        'manufacturing/sales order line references from shop floor placards'
    )
    VERSION = '1.6.0'
    AUTHOR = _("Chris O'Neal InvenTree fork")

    # After internal InvenTree barcodes, before supplier-specific plugins.
    BARCODE_PRIORITY = 50

    SETTINGS = {
        'ORDER_REF_REGEX': {
            'name': _('Order reference regex'),
            'description': _(
                'Regular expression (full match) for MO/SO placard barcodes. '
                'The entire trimmed scan must match.'
            ),
            'default': DEFAULT_ORDER_REF_REGEX,
        },
        'PLACARD_OCR_FALLBACK': {
            'name': _('Placard OCR fallback'),
            'description': _(
                'When enabled, still-image placard reads without a structured '
                'QR code continue to use Tesseract OCR for quantity text.'
            ),
            'default': True,
            'validator': bool,
        },
        'SNAP_DEBUG_CAPTURE': {
            'name': _('Save snap debug captures'),
            'description': _(
                'When enabled and a snap debug directory is configured, save '
                'each read-placard / ocr-qty upload and parse result to disk '
                'for operator verification. Never served over HTTP.'
            ),
            'default': False,
            'validator': bool,
        },
        'SNAP_DEBUG_DIR': {
            'name': _('Snap debug directory'),
            'description': _(
                'Absolute filesystem path outside media/static for debug '
                'captures. The INVENTREE_SNAP_DEBUG_DIR environment variable '
                'overrides this setting when set.'
            ),
            'default': '',
        },
        'SNAP_DEBUG_MAX_ENTRIES': {
            'name': _('Snap debug retention'),
            'description': _(
                'Maximum number of snap debug entries to keep (oldest pruned).'
            ),
            'default': 50,
            'validator': int,
        },
        'PENDING_PART_CATEGORY_NAME': {
            'name': _('Pending part category'),
            'description': _(
                'Category name for placeholder parts created when Quick Count '
                'adds stock for an unknown IPN. Created automatically if missing.'
            ),
            'default': 'Pending review',
        },
        'PENDING_PART_NOTIFY_GROUP': {
            'name': _('Pending part notify group'),
            'description': _(
                'Optional auth group name to notify when a pending part is flagged. '
                'When empty, active superusers are notified.'
            ),
            'default': '',
        },
    }

    def scan(self, barcode_data: str, user, **kwargs) -> dict | None:
        """Match part IPN or order reference barcodes."""
        data = normalize_barcode(barcode_data)

        if not data:
            return None

        order_regex = str(
            self.get_setting('ORDER_REF_REGEX', backup_value=DEFAULT_ORDER_REF_REGEX)
        )

        parsed_qr = parse_structured_placard_qr(data, order_regex)
        if parsed_qr is not None:
            payload: dict = {
                'match_type': 'placard_qr',
                'success': _('Recognized structured placard QR code'),
            }
            apply_parsed_placard_qr_to_payload(
                payload, parsed_qr, user, expect=None, from_qr=True
            )
            return payload

        part = match_part_by_ipn(data)

        if part is not None:
            if not check_user_permission(user, Part, 'view'):
                return None

            label = Part.barcode_model_type()

            return {
                label: part.format_matched_response(user=user),
                'success': _('Found matching part'),
            }

        if matches_order_ref(data, order_regex):
            order_ref = normalize_barcode(data).upper()
            return {
                'order_ref': order_ref,
                'match_type': 'order_ref',
                'success': _('Recognized order reference barcode'),
            }

        location, location_error = resolve_stock_location_by_name(data)

        if location_error:
            return {'error': location_error}

        if location is not None:
            if not check_user_permission(user, StockLocation, 'view'):
                return None

            label = StockLocation.barcode_model_type()

            return {
                label: location.format_matched_response(user=user),
                'success': _('Found matching stock location'),
            }

        try:
            unmatched_ipn = validate_pending_part_ipn(data)
        except PendingPartIpnError:
            return None

        return {'unmatched_part_ipn': unmatched_ipn, 'match_type': 'unmatched_part_ipn'}

    def setup_urls(self):
        """Custom endpoints for shop-floor Quick Count."""
        return [
            path('ocr-qty/', ShopFloorBarcodePlacardOcrView.as_view(), name='ocr-qty'),
            path(
                'read-placard/',
                ShopFloorBarcodeReadPlacardView.as_view(),
                name='read-placard',
            ),
            path('quick-count/', ShopFloorQuickCountView.as_view(), name='quick-count'),
            path(
                'pending-parts/',
                ShopFloorPendingPartsView.as_view(),
                name='pending-parts',
            ),
            path('find/', ShopFloorFindView.as_view(), name='find'),
            path(
                'move-location/preview/',
                ShopFloorMoveLocationPreviewView.as_view(),
                name='move-location-preview',
            ),
            path(
                'move-location/',
                ShopFloorMoveLocationView.as_view(),
                name='move-location',
            ),
        ]
