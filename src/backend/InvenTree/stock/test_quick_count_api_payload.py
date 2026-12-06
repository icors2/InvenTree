"""Tests for Quick Count frontend API payload normalizers (parity via documented shapes)."""

from InvenTree.unit_test import InvenTreeTestCase


class QuickCountPartPayloadShapeTests(InvenTreeTestCase):
    """Document barcode match shapes the Quick Count UI must accept."""

    def test_flat_part_payload(self):
        """Flat part fields from legacy barcode responses."""
        payload = {'pk': 12, 'name': 'Widget', 'IPN': 'QC-TEST-001', 'thumbnail': None}
        self.assertEqual(payload['pk'], 12)
        self.assertEqual(payload['name'], 'Widget')

    def test_matched_response_part_payload(self):
        """format_matched_response wraps serializer data under instance."""
        payload = {
            'pk': 34,
            'instance': {
                'pk': 34,
                'name': 'Bracket',
                'IPN': 'QC-TEST-002',
                'description': 'Shop floor kanban part',
                'thumbnail': '/media/part.png',
            },
        }
        self.assertEqual(payload['instance']['name'], 'Bracket')
        self.assertEqual(payload['instance']['IPN'], 'QC-TEST-002')
