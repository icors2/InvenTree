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
