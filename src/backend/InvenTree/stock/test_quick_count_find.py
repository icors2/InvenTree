"""Tests for Quick Count Find (plugin POST /plugin/shopfloorbarcode/find/)."""

import json
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.contrib.auth.models import AnonymousUser
from django.test import RequestFactory

from InvenTree.unit_test import InvenTreeAPITestCase
from part.models import Part, PartCategory
from plugin.builtin.barcodes.shop_floor_barcode import ShopFloorFindView
from stock import quick_count_find
from stock.models import StockItem, StockLocation
from stock.quick_count_pending_part import METADATA_FLAG

FIND_URL = '/plugin/shopfloorbarcode/find/'


def _post_find(test_case, user, payload: dict, *, expected_code: int = 200) -> dict:
    factory = RequestFactory()
    request = factory.post(
        FIND_URL, data=json.dumps(payload), content_type='application/json'
    )
    request.user = user
    response = ShopFloorFindView.as_view()(request)
    if response.status_code != expected_code:
        raise AssertionError(
            f'find status {response.status_code}, body={response.content!r}'
        )
    return json.loads(response.content.decode() or '{}')


class QuickCountFindTests(InvenTreeAPITestCase):
    """Synthetic fixtures for part, order, and location Find searches."""

    roles = ['part.view', 'stock.view', 'stock_location.view']

    @classmethod
    def setUpTestData(cls):
        """Seed synthetic parts, locations, and tagged stock for Find tests."""
        super().setUpTestData()

        cls.part = Part.objects.create(
            name='Find Test Part', IPN='QC-FIND-001', description='Synthetic'
        )
        cls.near_miss = Part.objects.create(
            name='Near Miss', IPN='QC-FIND-001X', description='Synthetic'
        )

        cls.pending_category = PartCategory.objects.create(
            name='Pending review', description='test'
        )
        cls.pending_part = Part.objects.create(
            name='Pending Find', IPN='QC-FIND-PENDING-1', category=cls.pending_category
        )
        cls.pending_part.set_metadata(METADATA_FLAG, True)

        cls.shelf_z = StockLocation.objects.create(name='Shelf Z')
        cls.area_1 = StockLocation.objects.create(name='Area 1')
        cls.parent_rack = StockLocation.objects.create(
            name='Parent Rack', structural=True
        )
        cls.child_bin = StockLocation.objects.create(
            name='Child Bin', parent=cls.parent_rack
        )

        cls.item_a = StockItem.objects.create(
            part=cls.part, location=cls.shelf_z, quantity=4
        )
        cls.item_a.set_metadata('order_ref', 'FAB0099999-001-0101')
        cls.item_a.set_metadata('mock', True)

        cls.item_b = StockItem.objects.create(
            part=cls.part, location=cls.area_1, quantity=2
        )

        cls.item_header = StockItem.objects.create(
            part=cls.part, location=cls.shelf_z, quantity=3
        )
        cls.item_header.set_metadata('order_ref', 'SYNTH0001234')

        cls.item_full_mo = StockItem.objects.create(
            part=cls.part, location=cls.area_1, quantity=5
        )
        cls.item_full_mo.set_metadata('order_ref', 'SYNTH0001234-002-0105')

        cls.item_kanban = StockItem.objects.create(
            part=cls.near_miss, location=cls.shelf_z, quantity=1
        )
        cls.item_kanban.set_metadata('order_ref', 'KANBAN')

        cls.pending_stock = StockItem.objects.create(
            part=cls.pending_part, location=cls.shelf_z, quantity=6
        )
        cls.pending_stock.set_metadata('order_ref', 'FAB0099999-001-0101')

        cls.child_stock = StockItem.objects.create(
            part=cls.part, location=cls.child_bin, quantity=7
        )

    def test_unauthenticated(self):
        """Anonymous POST is rejected before JSON handling."""
        factory = RequestFactory()
        request = factory.post(
            FIND_URL,
            data=json.dumps({'search_type': 'part', 'query': 'QC-FIND-001'}),
            content_type='application/json',
        )
        request.user = AnonymousUser()
        response = ShopFloorFindView.as_view()(request)
        self.assertIn(response.status_code, (401, 302))

    def test_view_only_permission_denied(self):
        """Users without stock view permission receive 403."""
        user = get_user_model().objects.create_user(
            username='find_noperm', email='find@example.com', password='find'
        )
        data = _post_find(
            self,
            user,
            {'search_type': 'part', 'query': 'QC-FIND-001'},
            expected_code=403,
        )
        self.assertEqual(data['error'], 'permission_denied')

    def test_invalid_payload(self):
        """Malformed search type or empty query returns 400."""
        data = _post_find(
            self, self.user, {'search_type': 'bogus', 'query': 'x'}, expected_code=400
        )
        self.assertEqual(data['error'], 'invalid_search_type')

        empty = _post_find(
            self, self.user, {'search_type': 'part', 'query': '   '}, expected_code=400
        )
        self.assertEqual(empty['error'], 'empty_query')

    def test_non_object_json_body(self):
        """JSON arrays or null must not produce a server error."""
        factory = RequestFactory()
        for raw in ('null', '[]', '"text"'):
            request = factory.post(FIND_URL, data=raw, content_type='application/json')
            request.user = self.user
            response = ShopFloorFindView.as_view()(request)
            self.assertEqual(response.status_code, 400)
            data = json.loads(response.content.decode())
            self.assertEqual(data['error'], 'invalid_json')

    def test_part_search_case_insensitive(self):
        """Part IPN lookup is case-insensitive exact match."""
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'qc-find-001'}
        )
        self.assertIsNone(data['error'])
        self.assertFalse(data['resolved']['part']['pending'])
        self.assertEqual(data['resolved']['part']['IPN'], 'QC-FIND-001')
        self.assertEqual(len(data['results']), 6)

        miss = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'QC-FIND-002'}
        )
        self.assertEqual(miss['error'], 'part_not_found')
        self.assertEqual(miss['results'], [])

    def test_part_partial_multi_ipn(self):
        """Partial IPN search returns stock for every matching part."""
        part_a = Part.objects.create(name='Bracket A', IPN='SYN-109060-A01')
        part_b = Part.objects.create(name='Bracket B', IPN='SYN-109060-A02')
        StockItem.objects.create(part=part_a, location=self.shelf_z, quantity=3)
        StockItem.objects.create(part=part_b, location=self.area_1, quantity=2)
        data = _post_find(self, self.user, {'search_type': 'part', 'query': '109060'})
        self.assertIsNone(data['error'])
        self.assertIsNone(data['resolved']['part'])
        ipns = {row['part_ipn'] for row in data['results']}
        self.assertEqual(ipns, {'SYN-109060-A01', 'SYN-109060-A02'})

    def test_part_partial_case_insensitive(self):
        """Partial IPN match is case-insensitive."""
        part_a = Part.objects.create(name='Case Partial', IPN='SYN-109060-A01')
        StockItem.objects.create(part=part_a, location=self.shelf_z, quantity=1)
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': '109060-a01'}
        )
        self.assertIsNone(data['error'])
        self.assertEqual(len(data['results']), 1)
        self.assertEqual(data['results'][0]['part_ipn'], 'SYN-109060-A01')

    def test_part_partial_ranking(self):
        """Exact IPN rows sort before prefix and contains matches."""
        exact = Part.objects.create(name='Rank Exact', IPN='SYN-RANK-TGT')
        prefix = Part.objects.create(name='Rank Prefix', IPN='SYN-RANK-TGT-2')
        contains = Part.objects.create(name='Rank Contains', IPN='XX-SYN-RANK-TGT-YY')
        name_only = Part.objects.create(
            name='label SYN-RANK-TGT label', IPN='SYN-RANK-NAME'
        )
        newest = self.shelf_z
        for part in (exact, prefix, contains, name_only):
            StockItem.objects.create(part=part, location=newest, quantity=1)

        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'SYN-RANK-TGT'}
        )
        self.assertIsNone(data['error'])
        order = [row['part_ipn'] for row in data['results']]
        self.assertEqual(
            order,
            ['SYN-RANK-TGT', 'SYN-RANK-TGT-2', 'XX-SYN-RANK-TGT-YY', 'SYN-RANK-NAME'],
        )

    def test_part_short_query_exact_only(self):
        """Queries shorter than three characters use exact IPN match only."""
        part_a = Part.objects.create(name='Short Query', IPN='SYN-109060-A01')
        StockItem.objects.create(part=part_a, location=self.shelf_z, quantity=1)
        data = _post_find(self, self.user, {'search_type': 'part', 'query': 'SY'})
        self.assertEqual(data['error'], 'part_not_found')
        self.assertEqual(data['results'], [])

    def test_part_no_stock_with_matches(self):
        """no_stock when parts match but none have in-stock quantity."""
        Part.objects.create(name='Orphan', IPN='SYN-109060-ORPHAN')
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': '109060-ORPHAN'}
        )
        self.assertEqual(data['error'], 'no_stock')
        self.assertIsNone(data['resolved']['part'])

    @patch.object(quick_count_find, 'FIND_RESULT_CAP', 2)
    def test_partial_truncated(self):
        """Partial searches still honor the result cap."""
        for idx in range(4):
            part = Part.objects.create(
                name=f'Cap {idx}', IPN=f'SYN-CAP-109999-{idx:02d}'
            )
            StockItem.objects.create(part=part, location=self.shelf_z, quantity=1)
        data = _post_find(self, self.user, {'search_type': 'part', 'query': '109999'})
        self.assertTrue(data['truncated'])
        self.assertEqual(data['result_count'], 2)

    def test_decimal_quantity_aggregation(self):
        """Grouped quantities sum with decimal arithmetic, not float drift."""
        loc = StockLocation.objects.create(name='Decimal Bin')
        for _ in range(3):
            StockItem.objects.create(part=self.part, location=loc, quantity=0.1)
        data = _post_find(
            self, self.user, {'search_type': 'location', 'query': 'Decimal Bin'}
        )
        self.assertIsNone(data['error'])
        self.assertEqual(len(data['results']), 1)
        self.assertEqual(data['results'][0]['quantity'], 0.3)

    def test_part_grouping_untagged_and_order(self):
        """Rows aggregate per location and order_ref metadata."""
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'QC-FIND-001'}
        )
        by_loc_order = {
            (r['location_name'], r['order_ref']): r['quantity'] for r in data['results']
        }
        self.assertEqual(by_loc_order['Shelf Z', 'FAB0099999-001-0101'], 4.0)
        self.assertEqual(by_loc_order['Shelf Z', 'SYNTH0001234'], 3.0)
        self.assertEqual(by_loc_order['Area 1', None], 2.0)
        self.assertEqual(by_loc_order['Area 1', 'SYNTH0001234-002-0105'], 5.0)

    def test_part_no_stock(self):
        """Known part with no in-stock rows returns no_stock."""
        empty_part = Part.objects.create(name='Empty', IPN='QC-FIND-EMPTY')
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'QC-FIND-EMPTY'}
        )
        self.assertEqual(data['error'], 'no_stock')
        self.assertEqual(data['resolved']['part']['pk'], empty_part.pk)

    def test_pending_part_flag(self):
        """Pending-review placeholder stock is included with part_pending."""
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'QC-FIND-PENDING-1'}
        )
        self.assertIsNone(data['error'])
        self.assertTrue(data['results'][0]['part_pending'])

    def test_order_exact_and_case(self):
        """Order search matches metadata order_ref case-insensitively."""
        data = _post_find(
            self, self.user, {'search_type': 'order', 'query': 'fab0099999-001-0101'}
        )
        self.assertIsNone(data['error'])
        self.assertEqual(len(data['results']), 2)

    def test_order_non_regex_kanban(self):
        """Order lookup does not require ORDER_REF_REGEX shape."""
        data = _post_find(self, self.user, {'search_type': 'order', 'query': 'KANBAN'})
        self.assertIsNone(data['error'])
        self.assertEqual(len(data['results']), 1)
        self.assertEqual(data['results'][0]['part_ipn'], 'QC-FIND-001X')

    def test_order_header_prefix_matches_full_ref(self):
        """Header-only MO query also matches full stored refs."""
        data = _post_find(
            self, self.user, {'search_type': 'order', 'query': 'SYNTH0001234'}
        )
        self.assertIsNone(data['error'])
        refs = {row['order_ref'] for row in data['results']}
        self.assertIn('SYNTH0001234', refs)
        self.assertIn('SYNTH0001234-002-0105', refs)

    def test_order_full_ref_exact_not_substring(self):
        """Dashed order queries do not substring-match longer refs."""
        data = _post_find(
            self, self.user, {'search_type': 'order', 'query': 'SYNTH0001234-002-0105'}
        )
        self.assertIsNone(data['error'])
        self.assertEqual(len(data['results']), 1)

        partial = _post_find(
            self, self.user, {'search_type': 'order', 'query': 'SYNTH0001234-002'}
        )
        self.assertEqual(partial['error'], 'no_stock')

    def test_order_not_batch(self):
        """Batch codes are not treated as MO/SO metadata."""
        item = StockItem.objects.create(
            part=self.part,
            location=self.shelf_z,
            quantity=1,
            batch='FAB0099999-001-0101',
        )
        data = _post_find(
            self, self.user, {'search_type': 'order', 'query': 'FAB0099999-001-0101'}
        )
        pks = {r['part_pk'] for r in data['results']}
        self.assertNotIn(item.pk, pks)

    def test_location_case_no_cascade(self):
        """Location search is by exact bin, not child cascade."""
        data = _post_find(
            self, self.user, {'search_type': 'location', 'query': 'shelf z'}
        )
        self.assertIsNone(data['error'])
        locs = {r['location_name'] for r in data['results']}
        self.assertIn('Shelf Z', locs)
        self.assertNotIn('Child Bin', locs)

        child = _post_find(
            self, self.user, {'search_type': 'location', 'query': 'Child Bin'}
        )
        self.assertEqual(len(child['results']), 1)

    def test_location_structural(self):
        """Structural parent locations return location_structural."""
        data = _post_find(
            self, self.user, {'search_type': 'location', 'query': 'Parent Rack'}
        )
        self.assertEqual(data['error'], 'location_structural')

    def test_location_ambiguous(self):
        """Duplicate location names surface the plugin ambiguity message."""
        StockLocation.objects.create(name='Dup-Loc')
        StockLocation.objects.create(name='dup-loc')
        data = _post_find(
            self, self.user, {'search_type': 'location', 'query': 'DUP-LOC'}
        )
        self.assertEqual(data['error'], 'location_ambiguous')
        self.assertIn('location_ambiguous_message', data)

    def test_part_description_on_results(self):
        """Each result row includes trimmed part description or empty string."""
        described = Part.objects.create(
            name='SYN-DESC-IPN',
            IPN='SYN-DESC-IPN',
            description='  Synthetic find description  ',
        )
        named = Part.objects.create(
            name='SYN-DESC-NAME', IPN='SYN-DESC-NAMED', description=''
        )
        StockItem.objects.create(part=described, location=self.shelf_z, quantity=2)
        StockItem.objects.create(part=named, location=self.area_1, quantity=1)
        data = _post_find(self, self.user, {'search_type': 'part', 'query': 'SYN-DESC'})
        self.assertIsNone(data['error'])
        by_ipn = {row['part_ipn']: row for row in data['results']}
        self.assertEqual(
            by_ipn['SYN-DESC-IPN']['part_description'], 'Synthetic find description'
        )
        self.assertEqual(by_ipn['SYN-DESC-NAMED']['part_description'], '')

    def test_mock_flag(self):
        """Mock metadata is exposed on grouped result rows."""
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'QC-FIND-001'}
        )
        mocked = [r for r in data['results'] if r['mock']]
        self.assertTrue(any(mocked))

    @patch.object(quick_count_find, 'FIND_RESULT_CAP', 2)
    def test_truncated(self):
        """Responses cap at FIND_RESULT_CAP with truncated set."""
        data = _post_find(
            self, self.user, {'search_type': 'part', 'query': 'QC-FIND-001'}
        )
        self.assertTrue(data['truncated'])
        self.assertEqual(data['result_count'], 2)
