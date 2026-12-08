"""Tests for Quick Count Move Location plugin endpoints."""

import json

from django.contrib.auth import get_user_model
from django.test import RequestFactory

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part
from plugin.builtin.barcodes.shop_floor_barcode import (
    ShopFloorMoveLocationPreviewView,
    ShopFloorMoveLocationView,
)
from stock.models import StockItem, StockLocation

PREVIEW_URL = '/plugin/shopfloorbarcode/move-location/preview/'
MOVE_URL = '/plugin/shopfloorbarcode/move-location/'


def _post_view(view_cls, user, url: str, payload: dict):
    factory = RequestFactory()
    request = factory.post(
        url, data=json.dumps(payload), content_type='application/json'
    )
    request.user = user
    return view_cls.as_view()(request)


class QuickCountMoveLocationTests(InvenTreeAPITestCase):
    """Move-location preview and commit behaviour."""

    roles = ['part.view', 'stock.view', 'stock.change', 'stock_location.view']

    @classmethod
    def setUpTestData(cls):
        """Synthetic aisle, child bins, and stock rows for move scenarios."""
        super().setUpTestData()

        cls.part_a = Part.objects.create(name='Synth Widget', IPN='SYN-MOVE-001')
        cls.part_b = Part.objects.create(name='Synth Bracket', IPN='SYN-MOVE-002')

        cls.source = StockLocation.objects.create(name='SYN-AISLE-01')
        cls.destination = StockLocation.objects.create(name='SYN-AISLE-02')
        cls.empty_source = StockLocation.objects.create(name='SYN-AISLE-EMPTY')
        cls.structural_dest = StockLocation.objects.create(
            name='SYN-RACK-PARENT', structural=True
        )

        cls.child_a = StockLocation.objects.create(
            name='SYN-CHILD-A', parent=cls.source
        )
        cls.child_b = StockLocation.objects.create(
            name='SYN-CHILD-B', parent=cls.source
        )

        cls.item_one = StockItem.objects.create(
            part=cls.part_a, location=cls.source, quantity=5
        )
        cls.item_two = StockItem.objects.create(
            part=cls.part_b, location=cls.source, quantity=3
        )
        cls.item_child = StockItem.objects.create(
            part=cls.part_a, location=cls.child_a, quantity=7
        )

    def test_preview_lists_direct_stock_and_child_warning(self):
        """Preview includes direct rows and child-location stock summary."""
        response = _post_view(
            ShopFloorMoveLocationPreviewView,
            self.user,
            PREVIEW_URL,
            {'source': self.source.pk, 'destination': self.destination.pk},
        )
        self.assertEqual(response.status_code, 200)
        body = json.loads(response.content.decode())

        self.assertEqual(body['stock_row_count'], 2)
        self.assertEqual(body['distinct_part_count'], 2)
        self.assertEqual(body['source']['pk'], self.source.pk)

        child_names = {row['name'] for row in body['child_locations_with_stock']}
        self.assertIn('SYN-CHILD-A', child_names)
        self.assertNotIn('SYN-CHILD-B', child_names)

    def test_preview_same_location_rejected(self):
        """Source and destination cannot be identical."""
        response = _post_view(
            ShopFloorMoveLocationPreviewView,
            self.user,
            PREVIEW_URL,
            {'source': self.source.pk, 'destination': self.source.pk},
        )
        self.assertEqual(response.status_code, 400)
        body = json.loads(response.content.decode())
        self.assertEqual(body['error'], 'same_location')

    def test_preview_empty_source(self):
        """Empty source returns empty_source with location context."""
        response = _post_view(
            ShopFloorMoveLocationPreviewView,
            self.user,
            PREVIEW_URL,
            {'source': self.empty_source.pk, 'destination': self.destination.pk},
        )
        self.assertEqual(response.status_code, 400)
        body = json.loads(response.content.decode())
        self.assertEqual(body['error'], 'empty_source')
        self.assertEqual(body['source']['pk'], self.empty_source.pk)

    def test_preview_structural_destination(self):
        """Cannot move into a structural parent location."""
        response = _post_view(
            ShopFloorMoveLocationPreviewView,
            self.user,
            PREVIEW_URL,
            {'source': self.source.pk, 'destination': self.structural_dest.pk},
        )
        self.assertEqual(response.status_code, 400)
        body = json.loads(response.content.decode())
        self.assertEqual(body['error'], 'destination_structural')

    def test_move_transfers_direct_stock_only(self):
        """Commit moves direct stock and leaves child-location stock untouched."""
        response = _post_view(
            ShopFloorMoveLocationView,
            self.user,
            MOVE_URL,
            {'source': self.source.pk, 'destination': self.destination.pk},
        )
        self.assertEqual(response.status_code, 200)
        body = json.loads(response.content.decode())
        self.assertEqual(body['moved_stock_row_count'], 2)

        self.item_one.refresh_from_db()
        self.item_two.refresh_from_db()
        self.item_child.refresh_from_db()

        self.assertEqual(self.item_one.location_id, self.destination.pk)
        self.assertEqual(self.item_two.location_id, self.destination.pk)
        self.assertEqual(self.item_child.location_id, self.child_a.pk)
        self.assertEqual(float(self.item_child.quantity), 7.0)

    def test_move_permission_denied_without_change_role(self):
        """Stock change permission is required to commit a move."""
        denied = get_user_model().objects.create_user(
            username='qc_move_denied',
            email='denied@example.test',
            password='password123',
        )

        response = _post_view(
            ShopFloorMoveLocationView,
            denied,
            MOVE_URL,
            {'source': self.source.pk, 'destination': self.destination.pk},
        )
        self.assertEqual(response.status_code, 403)
        body = json.loads(response.content.decode())
        self.assertEqual(body['error'], 'permission_denied')
