"""API tests for shop-floor Quick Count stock matching behaviour."""

import json
from datetime import datetime, timedelta
from datetime import timezone as dt_timezone
from unittest.mock import patch

from django.contrib.auth.models import Group
from django.core import mail
from django.test import RequestFactory, override_settings
from django.urls import reverse
from django.utils import timezone

from common.models import NotificationMessage
from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part, PartCategory
from plugin import registry
from plugin.builtin.barcodes.shop_floor_barcode import ShopFloorQuickCountView
from plugin.builtin.integration.core_notifications import InvenTreeEmailNotifications
from stock.models import StockItem, StockLocation
from stock.quick_count_pending_part import (
    METADATA_FLAG,
    get_or_create_pending_category,
    pending_part_review_notification_context,
    validate_pending_part_ipn,
)
from stock.quick_count_service import quick_count_add, quick_count_subtract
from stock.quick_count_subtract_plan import (
    InsufficientStockError,
    SubtractLine,
    plan_quick_count_subtract,
)

PLUGIN_SLUG = 'shopfloorbarcode'
QUICK_COUNT_URL = '/plugin/shopfloorbarcode/quick-count/'


def _post_quick_count(
    test_case, user, payload: dict, *, expected_code: int = 200
) -> dict:
    """POST the plugin quick-count view (session-auth, JSON body)."""
    factory = RequestFactory()
    request = factory.post(
        QUICK_COUNT_URL, data=json.dumps(payload), content_type='application/json'
    )
    request.user = user
    with test_case.captureOnCommitCallbacks(execute=True):
        response = ShopFloorQuickCountView.as_view()(request)
    if response.status_code != expected_code:
        raise AssertionError(
            f'quick-count status {response.status_code}, body={response.content!r}'
        )
    return json.loads(response.content.decode() or '{}')


class QuickCountStockMatchTests(InvenTreeAPITestCase):
    """Ensure stock items can be matched by part, location, and order_ref metadata."""

    roles = ['part.view', 'stock.view', 'stock.add', 'stock.change']

    @classmethod
    def setUpTestData(cls):
        """Create part, location, and stock with order_ref metadata."""
        super().setUpTestData()

        cls.part = Part.objects.create(name='Quick Count Part', IPN='QC-TEST-001')
        cls.location = StockLocation.objects.create(name='Shelf A')
        cls.other_location = StockLocation.objects.create(name='Shelf B')

        cls.item = StockItem.objects.create(
            part=cls.part, location=cls.location, quantity=10
        )
        cls.item.set_metadata('order_ref', 'FAB0018526-003-0102')

    def test_list_filter_part_location(self):
        """Stock list can narrow candidates by part and location."""
        url = reverse('api-stock-list')
        response = self.get(
            url, {'part': self.part.pk, 'location': self.location.pk, 'in_stock': True}
        )
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]['pk'], self.item.pk)

    def test_metadata_order_ref_round_trip(self):
        """order_ref metadata is persisted on the stock item."""
        self.item.refresh_from_db()
        self.assertEqual(self.item.get_metadata('order_ref'), 'FAB0018526-003-0102')

    def test_stock_add_on_existing_item(self):
        """Stock add endpoint increases quantity on an existing item."""
        url = reverse('api-stock-add')
        self.post(
            url,
            {
                'items': [{'pk': self.item.pk, 'quantity': 3}],
                'notes': 'quick count test',
            },
            expected_code=201,
        )
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity, 13)


class QuickCountOrderRefFlowTests(InvenTreeAPITestCase):
    """Quick Count create → metadata PATCH → add again → subtract (API parity)."""

    roles = ['part.view', 'stock.view', 'stock.add', 'stock.change']

    ORDER = 'FAB0099001-001-0101'

    @classmethod
    def setUpTestData(cls):
        """Part and location for order_ref create/add/subtract flow tests."""
        super().setUpTestData()
        registry.set_plugin_states({PLUGIN_SLUG: True, 'inventreebarcode': False})
        cls.part = Part.objects.create(name='Kanban part', IPN='QC-KANBAN-01')
        cls.location = StockLocation.objects.create(name='BIN-A1')

    def _patch_order_ref(self, stock_pk: int, order_ref: str):
        """Mirror frontend PATCH /api/stock/<pk>/metadata/ (may redirect once)."""
        url = f'/api/stock/{stock_pk}/metadata/'
        data = {'metadata': {'order_ref': order_ref.strip().upper()}}
        rsp = self.patch(url, data, expected_code=301)
        self.patch(rsp.url, data, expected_code=200)

    def _normalize(self, value: str | None) -> str:
        return (value or '').strip().upper()

    def _find_match_pk(self, order_ref: str) -> int | None:
        """Add-path matching (normalized order_ref, single empty row)."""
        url = reverse('api-stock-list')
        rsp = self.get(
            url, {'part': self.part.pk, 'location': self.location.pk, 'in_stock': True}
        )
        rows = [row for row in rsp.data if not row.get('serial')]
        candidates: list[tuple[int, str | None]] = []
        for row in rows:
            item = StockItem.objects.get(pk=row['pk'])
            meta = item.get_metadata('order_ref')
            candidates.append((item.pk, meta))

        target = self._normalize(order_ref)
        exact = [
            pk for pk, meta in candidates if meta and self._normalize(meta) == target
        ]
        if len(exact) >= 1:
            return exact[0]
        empty = [pk for pk, meta in candidates if not (meta or '').strip()]
        if target and len(empty) == 1:
            return empty[0]
        if not target and len(empty) == 1:
            return empty[0]
        return None

    def _apply_subtract_plan(self, order_ref: str, quantity: float):
        """Build lines from DB and execute stock remove allocations."""
        items = StockItem.objects.filter(
            part=self.part, location=self.location, quantity__gt=0
        )
        base = timezone.now()
        lines = [
            SubtractLine(
                pk=item.pk,
                quantity=float(item.quantity),
                order_ref=item.get_metadata('order_ref'),
                creation_date=base + timedelta(minutes=index),
            )
            for index, item in enumerate(items.order_by('pk'))
        ]
        plan = plan_quick_count_subtract(lines, quantity, order_ref)
        remove_url = reverse('api-stock-remove')
        for alloc in plan.allocations:
            self.post(
                remove_url,
                {'items': [{'pk': alloc.pk, 'quantity': alloc.quantity}], 'notes': ''},
                expected_code=201,
            )
        return plan

    def test_create_metadata_add_again_then_subtract(self):
        """Quick Count endpoint: create, order_ref, add again, subtract."""
        rsp = _post_quick_count(
            self,
            self.user,
            {
                'mode': 'add',
                'part': self.part.pk,
                'location': self.location.pk,
                'quantity': 4,
                'order_ref': self.ORDER,
                'notes': 'quick count',
            },
        )
        stock_pk = rsp['stock_item_pk']
        item = StockItem.objects.get(pk=stock_pk)
        self.assertEqual(self._normalize(item.get_metadata('order_ref')), self.ORDER)

        match_pk = self._find_match_pk(self.ORDER)
        self.assertEqual(match_pk, stock_pk)

        _post_quick_count(
            self,
            self.user,
            {
                'mode': 'add',
                'part': self.part.pk,
                'location': self.location.pk,
                'quantity': 4,
                'order_ref': self.ORDER,
            },
        )
        item.refresh_from_db()
        self.assertEqual(item.quantity, 8)

        sub = _post_quick_count(
            self,
            self.user,
            {
                'mode': 'subtract',
                'part': self.part.pk,
                'location': self.location.pk,
                'quantity': 4,
                'order_ref': self.ORDER,
            },
        )
        self.assertFalse(sub['order_fallback'])
        item.refresh_from_db()
        self.assertEqual(item.quantity, 4)


class QuickCountSubtractPlanTests(InvenTreeAPITestCase):
    """Planner unit tests (parity with frontend quickCountSubtractPlan.ts)."""

    ORDER_A = 'FAB0099001-001-0101'
    ORDER_B = 'FAB0099002-001-0101'
    T0 = datetime(2025, 1, 1, 12, 0, tzinfo=dt_timezone.utc)
    T1 = datetime(2025, 1, 2, 12, 0, tzinfo=dt_timezone.utc)
    T2 = datetime(2025, 1, 3, 12, 0, tzinfo=dt_timezone.utc)

    def test_subtract_mo_match_fifo(self):
        """Matching MO rows are consumed oldest-first."""
        lines = [
            SubtractLine(2, 3, self.ORDER_A, self.T1),
            SubtractLine(1, 5, self.ORDER_A, self.T0),
        ]
        plan = plan_quick_count_subtract(lines, 6, self.ORDER_A)
        self.assertFalse(plan.order_fallback)
        by_pk = {a.pk: a.quantity for a in plan.allocations}
        self.assertEqual(by_pk[1], 5)
        self.assertEqual(by_pk[2], 1)

    def test_subtract_no_mo_mixed_bin(self):
        """No MO: prefer empty order_ref, then FIFO."""
        lines = [
            SubtractLine(10, 2, self.ORDER_B, self.T0),
            SubtractLine(11, 4, None, self.T1),
            SubtractLine(12, 3, self.ORDER_A, self.T2),
        ]
        plan = plan_quick_count_subtract(lines, 5, '')
        self.assertFalse(plan.order_fallback)
        by_pk = {a.pk: a.quantity for a in plan.allocations}
        self.assertEqual(by_pk[11], 4)
        self.assertEqual(by_pk[10], 1)

    def test_subtract_mo_given_not_found_fallback(self):
        """Unknown MO uses fallback pool and sets order_fallback."""
        lines = [
            SubtractLine(20, 2, None, self.T0),
            SubtractLine(21, 5, self.ORDER_B, self.T1),
        ]
        plan = plan_quick_count_subtract(lines, 3, self.ORDER_A)
        self.assertTrue(plan.order_fallback)
        by_pk = {a.pk: a.quantity for a in plan.allocations}
        self.assertEqual(by_pk[20], 2)
        self.assertEqual(by_pk[21], 1)

    def test_subtract_split_across_items(self):
        """Quantity spans multiple lines when one row is insufficient."""
        lines = [SubtractLine(30, 2, None, self.T0), SubtractLine(31, 4, None, self.T1)]
        plan = plan_quick_count_subtract(lines, 5, '')
        by_pk = {a.pk: a.quantity for a in plan.allocations}
        self.assertEqual(by_pk[30], 2)
        self.assertEqual(by_pk[31], 3)

    def test_subtract_insufficient_total(self):
        """Error when requested quantity exceeds available stock."""
        lines = [SubtractLine(40, 3, None, self.T0)]
        with self.assertRaises(InsufficientStockError) as ctx:
            plan_quick_count_subtract(lines, 5, '')
        self.assertEqual(ctx.exception.available, 3)
        self.assertEqual(ctx.exception.requested, 5)


class QuickCountServerConcurrencyTests(InvenTreeAPITestCase):
    """Server-side subtract must not over-deduct under sequential commits."""

    roles = ['part.view', 'stock.view', 'stock.add', 'stock.change']

    @classmethod
    def setUpTestData(cls):
        """Enable shop-floor plugin and seed one stock row."""
        super().setUpTestData()
        registry.set_plugin_states({PLUGIN_SLUG: True, 'inventreebarcode': False})
        cls.part = Part.objects.create(name='Concurrency part', IPN='QC-CONC-01')
        cls.location = StockLocation.objects.create(name='BIN-CONC')
        cls.item = StockItem.objects.create(
            part=cls.part, location=cls.location, quantity=5
        )

    def test_sequential_subtract_insufficient_after_first(self):
        """Second subtract fails when the first already consumed stock."""
        _post_quick_count(
            self,
            self.user,
            {
                'mode': 'subtract',
                'part': self.part.pk,
                'location': self.location.pk,
                'quantity': 3,
                'order_ref': '',
            },
        )
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity, 2)

        rsp = _post_quick_count(
            self,
            self.user,
            {
                'mode': 'subtract',
                'part': self.part.pk,
                'location': self.location.pk,
                'quantity': 3,
                'order_ref': '',
            },
            expected_code=400,
        )
        self.assertEqual(rsp['error'], 'insufficient_stock')
        self.assertEqual(float(rsp['available']), 2.0)

    def test_service_subtract_matches_planner_split(self):
        """Service applies split removals in one transaction."""
        split_loc = StockLocation.objects.create(name='BIN-SPLIT')
        StockItem.objects.create(part=self.part, location=split_loc, quantity=2)
        StockItem.objects.create(part=self.part, location=split_loc, quantity=4)
        result = quick_count_subtract(
            user=self.user,
            part_pk=self.part.pk,
            location_pk=split_loc.pk,
            quantity=5,
            order_ref='',
        )
        self.assertEqual(
            sorted(row['quantity'] for row in result['allocations']), [2, 3]
        )
        remaining = StockItem.objects.filter(
            part=self.part, location=split_loc, quantity__gt=0
        )
        self.assertEqual(remaining.count(), 1)
        self.assertEqual(float(remaining.first().quantity), 1)

    def test_add_persists_order_ref_without_separate_patch(self):
        """Add endpoint writes order_ref metadata in the same commit."""
        order = 'FAB0099010-001-0101'
        meta_loc = StockLocation.objects.create(name='BIN-META-ONLY')
        rsp = quick_count_add(
            user=self.user,
            part_pk=self.part.pk,
            location_pk=meta_loc.pk,
            quantity=2,
            order_ref=order,
        )
        item = StockItem.objects.get(pk=rsp['stock_item_pk'])
        self.assertEqual(item.get_metadata('order_ref'), order)


class QuickCountManualEntryNoOrderTests(InvenTreeAPITestCase):
    """HTTP add/subtract without MO/SO or scan metadata (initial inventory counts)."""

    roles = ['part.view', 'stock.view', 'stock.add', 'stock.change']

    @classmethod
    def setUpTestData(cls):
        """Enable shop-floor plugin and seed part/location for manual counts."""
        super().setUpTestData()
        registry.set_plugin_states({PLUGIN_SLUG: True, 'inventreebarcode': False})
        cls.part = Part.objects.create(name='Manual count part', IPN='QC-MANUAL-01')
        cls.location = StockLocation.objects.create(name='BIN-MANUAL-A')

    def test_add_without_order_ref(self):
        """Add stock when order_ref is omitted or empty."""
        rsp = _post_quick_count(
            self,
            self.user,
            {
                'mode': 'add',
                'part': self.part.pk,
                'location': self.location.pk,
                'quantity': 7,
                'order_ref': '',
            },
        )
        self.assertEqual(rsp['action'], 'created')
        item = StockItem.objects.get(pk=rsp['stock_item_pk'])
        self.assertEqual(float(item.quantity), 7)
        self.assertFalse((item.get_metadata('order_ref') or '').strip())

    def test_subtract_without_order_ref(self):
        """Subtract stock at a location with no MO/SO metadata on the row."""
        StockItem.objects.create(part=self.part, location=self.location, quantity=10)
        sub = _post_quick_count(
            self,
            self.user,
            {
                'mode': 'subtract',
                'part': self.part.pk,
                'location': self.location.pk,
                'quantity': 4,
                'order_ref': '',
            },
        )
        self.assertFalse(sub['order_fallback'])
        item = StockItem.objects.get(part=self.part, location=self.location)
        self.assertEqual(float(item.quantity), 6)


class QuickCountPendingPartTests(InvenTreeAPITestCase):
    """Placeholder parts when Quick Count scans an unknown IPN."""

    roles = ['part.view', 'stock.view', 'stock.add', 'stock.change']

    SYNTH_IPN = 'SNAP-IPN-PENDING-77'
    ORDER = 'FAB0099111-001-0101'

    @classmethod
    def setUpTestData(cls):
        """Enable shop-floor plugin and seed location for pending-part tests."""
        super().setUpTestData()
        registry.set_plugin_states({PLUGIN_SLUG: True, 'inventreebarcode': False})
        cls.location = StockLocation.objects.create(name='BIN-PENDING-QC')

    def _pending_payload(self, **overrides):
        body = {
            'mode': 'add',
            'create_pending_part': True,
            'pending_part_ipn': self.SYNTH_IPN,
            'location': self.location.pk,
            'quantity': 2,
            'order_ref': self.ORDER,
            'notes': 'pending quick count',
            'source': 'unit_test',
        }
        body.update(overrides)
        return body

    @patch('stock.quick_count_pending_part.trigger_notification')
    def test_create_pending_part_adds_stock_and_metadata(self, mock_notify):
        """Unknown IPN creates a placeholder part and adds stock."""
        mock_notify.return_value = True
        rsp = _post_quick_count(self, self.user, self._pending_payload())
        self.assertTrue(rsp['pending'])
        self.assertTrue(rsp['pending_part_created'])
        self.assertEqual(rsp['pending_part_ipn'], self.SYNTH_IPN)

        part = Part.objects.get(pk=rsp['part']['pk'])
        self.assertEqual(part.IPN, self.SYNTH_IPN)
        self.assertTrue(part.get_metadata(METADATA_FLAG))
        category = PartCategory.objects.get(pk=rsp['pending_category_pk'])
        self.assertEqual(part.category_id, category.pk)

        item = StockItem.objects.get(pk=rsp['stock_item_pk'])
        self.assertEqual(float(item.quantity), 2)
        self.assertEqual(item.get_metadata('order_ref'), self.ORDER)
        mock_notify.assert_called()

    @patch('stock.quick_count_pending_part.trigger_notification')
    def test_reuse_existing_pending_placeholder(self, mock_notify):
        """Second count reuses the same placeholder IPN in the pending category."""
        mock_notify.return_value = True
        first = _post_quick_count(self, self.user, self._pending_payload())
        second = _post_quick_count(self, self.user, self._pending_payload(quantity=1))
        self.assertTrue(first['pending_part_created'])
        self.assertFalse(second['pending_part_created'])
        self.assertEqual(first['part']['pk'], second['part']['pk'])
        self.assertEqual(Part.objects.filter(IPN__iexact=self.SYNTH_IPN).count(), 1)

    def test_subtract_with_create_pending_blocked(self):
        """Subtract cannot create placeholder parts."""
        rsp = _post_quick_count(
            self, self.user, self._pending_payload(mode='subtract'), expected_code=400
        )
        self.assertEqual(rsp['error'], 'pending_part_add_only')

    def test_invalid_ipn_rejected(self):
        """Unsafe IPN values are rejected before any database writes."""
        rsp = _post_quick_count(
            self,
            self.user,
            self._pending_payload(pending_part_ipn='bad ipn!'),
            expected_code=400,
        )
        self.assertEqual(rsp['error'], 'ipn_invalid_characters')

    def test_permission_denied_without_stock_add(self):
        """Same stock add/change gate as normal quick-count add."""
        from django.contrib.auth import get_user_model

        User = get_user_model()
        denied = User.objects.create_user('qc-denied', 'denied@example.com', 'pass')
        rsp = _post_quick_count(
            self, denied, self._pending_payload(), expected_code=403
        )
        self.assertEqual(rsp['error'], 'permission_denied')

    @patch('stock.quick_count_pending_part.trigger_notification')
    def test_notify_group_setting(self, mock_notify):
        """Configured notify group is passed to trigger_notification."""
        mock_notify.return_value = True
        plugin = registry.get_plugin(PLUGIN_SLUG)
        group = Group.objects.create(name='QC-Pending-Notify')
        plugin.set_setting('PENDING_PART_NOTIFY_GROUP', group.name)
        try:
            _post_quick_count(self, self.user, self._pending_payload())
            targets = mock_notify.call_args.kwargs.get('targets') or []
            self.assertTrue(any(getattr(t, 'pk', None) == group.pk for t in targets))
        finally:
            plugin.set_setting('PENDING_PART_NOTIFY_GROUP', '')

    def test_validate_ipn_helper(self):
        """Sanitizer enforces length and charset."""
        with self.assertRaises(ValueError):
            validate_pending_part_ipn('x' * 101)
        self.assertEqual(validate_pending_part_ipn(' ABC-123 '), 'ABC-123')

    @override_settings(
        EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
        TESTING_BYPASS_MAILCHECK=True,
        EMAIL_HOST='localhost',
        DEFAULT_FROM_EMAIL='noreply@example.test',
    )
    def test_pending_part_email_notification_renders(self):
        """Email notification plugin can render pending-part alerts without error."""
        from django.contrib.auth import get_user_model

        User = get_user_model()
        reviewer = User.objects.create_user(
            'qc-pending-email',
            'pending-mail@example.test',
            'pass',
            is_superuser=True,
            is_staff=True,
        )

        plugin = registry.get_plugin(PLUGIN_SLUG)
        category = get_or_create_pending_category(plugin)
        ipn = 'SYNTH-EMAIL-TPL-99'
        order = 'SYNTH-ORDER-REF-001'
        part = Part.objects.create(
            name=ipn,
            IPN=ipn,
            category=category,
            description='Synthetic pending placeholder',
        )

        email_plugin = InvenTreeEmailNotifications()
        email_plugin.set_user_setting('NOTIFY_BY_EMAIL', True, reviewer)

        context = pending_part_review_notification_context(
            part,
            user=self.user,
            ipn=ipn,
            _plugin=plugin,
            location_pk=self.location.pk,
            quantity=4,
            order_ref=order,
        )

        mail.outbox.clear()
        self.assertTrue(
            email_plugin.send_notification(
                part, 'shopfloorbarcode.pending_part_review', [reviewer], context
            )
        )
        self.assertEqual(len(mail.outbox), 1)

        message = mail.outbox[0]
        html = message.alternatives[0][0] if message.alternatives else message.body

        self.assertIn(ipn, html)
        self.assertIn(self.location.name, html)
        self.assertIn(order, html)
        self.assertIn(self.user.username, html)
        self.assertIn('Quick Count pending part', message.subject)

    def test_pending_part_creates_ui_notification(self):
        """End-to-end: bell notification is created and stock persists."""
        from django.contrib.auth import get_user_model

        User = get_user_model()
        reviewer = User.objects.create_user(
            'qc-pending-reviewer',
            'reviewer@example.com',
            'pass',
            is_superuser=True,
            is_staff=True,
        )
        category = 'shopfloorbarcode.pending_part_review'
        ipn = 'SYNTH-NOTIFY-E2E-01'
        NotificationMessage.objects.filter(category=category).delete()

        rsp = _post_quick_count(
            self, self.user, self._pending_payload(pending_part_ipn=ipn)
        )
        self.assertTrue(rsp['pending'])
        part = Part.objects.get(pk=rsp['part']['pk'])
        item = StockItem.objects.get(pk=rsp['stock_item_pk'])
        self.assertEqual(float(item.quantity), 2)

        reviewer_msgs = NotificationMessage.objects.filter(
            category=category, user=reviewer
        )
        self.assertEqual(reviewer_msgs.count(), 1)
        self.assertEqual(reviewer_msgs.first().target_object_id, str(part.pk))
        self.assertFalse(
            NotificationMessage.objects.filter(
                category=category, user=self.user
            ).exists()
        )

    def test_sole_superuser_actor_still_notified(self):
        """When the actor is the only superuser recipient, they still get the bell alert."""
        from django.contrib.auth import get_user_model

        User = get_user_model()
        User.objects.filter(is_superuser=True).exclude(pk=self.user.pk).update(
            is_superuser=False
        )
        self.user.is_superuser = True
        self.user.save()

        category = 'shopfloorbarcode.pending_part_review'
        ipn = 'SYNTH-SOLE-SU-01'
        NotificationMessage.objects.filter(category=category).delete()

        _post_quick_count(self, self.user, self._pending_payload(pending_part_ipn=ipn))
        self.assertEqual(
            NotificationMessage.objects.filter(
                category=category, user=self.user
            ).count(),
            1,
        )

    @patch('stock.quick_count_pending_part.trigger_notification')
    def test_notification_failure_does_not_roll_back_stock(self, mock_notify):
        """A post-commit notification error must not undo the pending part or stock."""
        mock_notify.side_effect = RuntimeError('notify blew up')
        ipn = 'SYNTH-NOTIFY-FAIL-01'
        rsp = _post_quick_count(
            self, self.user, self._pending_payload(pending_part_ipn=ipn)
        )
        self.assertTrue(rsp['pending'])
        part = Part.objects.get(IPN=ipn)
        item = StockItem.objects.get(pk=rsp['stock_item_pk'])
        self.assertEqual(float(item.quantity), 2)
        self.assertTrue(part.get_metadata(METADATA_FLAG))
        mock_notify.assert_called()
