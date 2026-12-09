"""Tests for single-thread Tesseract subprocess env used by placard OCR."""

from unittest.mock import MagicMock, patch

from django.test import SimpleTestCase

from plugin.builtin.barcodes.placard_tesseract import (
    _run_tesseract_single_thread,
    image_to_string,
    tesseract_subprocess_env,
)


class PlacardTesseractEnvTests(SimpleTestCase):
    """Verify OpenMP thread limits are applied to each Tesseract subprocess."""

    def test_subprocess_env_sets_omp_thread_limit(self):
        """Each Tesseract child should see OMP capped to one thread."""
        env = tesseract_subprocess_env()
        self.assertEqual(env['OMP_THREAD_LIMIT'], '1')
        self.assertEqual(env['OMP_NUM_THREADS'], '1')

    @patch('pytesseract.pytesseract.timeout_manager')
    @patch('plugin.builtin.barcodes.placard_tesseract.subprocess.Popen')
    def test_run_tesseract_passes_single_thread_env(self, mock_popen, _mock_timeout):
        """_run_tesseract_single_thread must not inherit the full parent OpenMP pool."""
        proc = MagicMock()
        proc.returncode = 0
        mock_popen.return_value = proc

        _run_tesseract_single_thread(
            '/tmp/in.png', '/tmp/out', 'txt', None, config='--psm 6', timeout=1.0
        )

        mock_popen.assert_called_once()
        env = mock_popen.call_args.kwargs['env']
        self.assertEqual(env['OMP_THREAD_LIMIT'], '1')
        self.assertEqual(env['OMP_NUM_THREADS'], '1')

    @patch('plugin.builtin.barcodes.placard_tesseract._run_tesseract_single_thread')
    @patch('pytesseract.pytesseract.save')
    @patch('pytesseract.pytesseract._read_output', return_value='hello')
    def test_image_to_string_reads_txt_output(self, _mock_read, mock_save, mock_run):
        """image_to_string uses the single-thread runner and returns OCR text."""
        from contextlib import contextmanager

        @contextmanager
        def fake_save(_image):
            yield ('tmp', '/tmp/in.png')

        mock_save.side_effect = fake_save
        from PIL import Image

        text = image_to_string(Image.new('RGB', (4, 4)), config='--psm 6', timeout=2)
        self.assertEqual(text, 'hello')
        mock_run.assert_called_once()
        self.assertEqual(mock_run.call_args.kwargs['config'], '--psm 6')
        self.assertEqual(mock_run.call_args.kwargs['timeout'], 2)
