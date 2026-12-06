"""API tests for shop-floor Quick Count stock matching behaviour."""

from django.urls import reverse

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part
from stock.models import StockItem, StockLocation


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
        cls.part = Part.objects.create(name='ANX placard part', IPN='ANX70LFT-P01')
        cls.location = StockLocation.objects.create(name='WLD-A301')

    def _patch_order_ref(self, stock_pk: int, order_ref: str):
        """Mirror frontend PATCH /api/stock/<pk>/metadata/ (may redirect once)."""
        url = f'/api/stock/{stock_pk}/metadata/'
        data = {'metadata': {'order_ref': order_ref.strip().upper()}}
        rsp = self.patch(url, data, expected_code=301)
        self.patch(rsp.url, data, expected_code=200)

    def _normalize(self, value: str | None) -> str:
        return (value or '').strip().upper()

    def _find_match_pk(self, order_ref: str, for_subtract: bool = False) -> int | None:
        """Client-side matching rules (normalized order_ref, empty fallback)."""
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
        if len(exact) == 1:
            return exact[0]
        empty = [pk for pk, meta in candidates if not (meta or '').strip()]
        if target and len(empty) == 1:
            return empty[0]
        if not target and len(empty) == 1:
            return empty[0]
        if for_subtract and target:
            return None
        return None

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

        # Second placard add — should match existing row, not create a new one.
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

        subtract_pk = self._find_match_pk(self.ORDER, for_subtract=True)
        self.assertEqual(subtract_pk, stock_pk)

        remove_url = reverse('api-stock-remove')
        self.post(
            remove_url,
            {'items': [{'pk': stock_pk, 'quantity': 4}], 'notes': ''},
            expected_code=201,
        )
        item.refresh_from_db()
        self.assertEqual(item.quantity, 4)

    def test_subtract_fallback_single_empty_order_ref(self):
        """Subtract with order_ref can use the only empty-metadata item at location."""
        item = StockItem.objects.create(
            part=self.part, location=self.location, quantity=5
        )
        self.assertEqual(item.get_metadata('order_ref'), None)

        pk = self._find_match_pk(self.ORDER, for_subtract=True)
        self.assertEqual(pk, item.pk)
