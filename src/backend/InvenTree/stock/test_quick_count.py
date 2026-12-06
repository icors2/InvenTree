"""API tests for shop-floor Quick Count stock matching behaviour."""

from datetime import datetime, timedelta
from datetime import timezone as dt_timezone

from django.urls import reverse
from django.utils import timezone

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part
from stock.models import StockItem, StockLocation
from stock.quick_count_subtract_plan import (
    InsufficientStockError,
    SubtractLine,
    plan_quick_count_subtract,
)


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
        """Create stock, persist order_ref, second add hits same item, subtract works."""
        create_url = reverse('api-stock-list')
        self.post(
            create_url,
            {'part': self.part.pk, 'location': self.location.pk, 'quantity': 4},
            expected_code=201,
        )
        stock_pk = StockItem.objects.get(part=self.part, location=self.location).pk
        self._patch_order_ref(stock_pk, self.ORDER)

        item = StockItem.objects.get(pk=stock_pk)
        self.assertEqual(self._normalize(item.get_metadata('order_ref')), self.ORDER)

        match_pk = self._find_match_pk(self.ORDER)
        self.assertEqual(match_pk, stock_pk)

        add_url = reverse('api-stock-add')
        self.post(
            add_url,
            {'items': [{'pk': stock_pk, 'quantity': 4}], 'notes': ''},
            expected_code=201,
        )
        item.refresh_from_db()
        self.assertEqual(item.quantity, 8)

        plan = self._apply_subtract_plan(self.ORDER, 4)
        self.assertFalse(plan.order_fallback)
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
