#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const movePanel = readFileSync(
  join(root, 'src/components/quickcount/QuickCountMoveLocationPanel.tsx'),
  'utf8'
);

assert.doesNotMatch(
  movePanel,
  /QuickCountSharedScanner/,
  'Move Location must not use the full shared scanner (placard / Camera switcher)'
);

assert.match(
  movePanel,
  /QuickCountInlineBarcodeScanner/,
  'Move Location uses the inline Barcode / QR scanner inlay'
);

assert.doesNotMatch(
  movePanel,
  /ReadPlacardResult|postReadPlacard|applyReadPlacardResult/,
  'Move Location must not call placard OCR'
);

assert.doesNotMatch(
  movePanel,
  /SegmentedControl/,
  'Move Location panel must not render Camera/Barcode mode switcher'
);

const inlineScanner = readFileSync(
  join(root, 'src/components/quickcount/QuickCountInlineBarcodeScanner.tsx'),
  'utf8'
);

assert.match(
  inlineScanner,
  /BarcodeCameraInput/,
  'Inline scanner mounts the live barcode camera inlay'
);

assert.match(
  inlineScanner,
  /placardScanMode/,
  'Move Location scanner uses the same placard-scan barcode mode as Count barcode tab'
);

assert.doesNotMatch(
  inlineScanner,
  /QuickCountCameraPreview|SegmentedControl|postReadPlacard|Collapse/,
  'Inline scanner must not include placard photo capture UI'
);

const quickCountPage = readFileSync(
  join(root, 'src/pages/stock/QuickCount.tsx'),
  'utf8'
);

assert.match(
  quickCountPage,
  /keepMounted=\{false\}/,
  'Quick Count tabs unmount inactive panels so only one camera consumer runs'
);

assert.match(
  quickCountPage,
  /countTabActive=\{activeTab === 'count'\}/,
  'Count tab activity still gates placard camera preview'
);

console.log('quickCountMoveLocationScanner.test.mjs: OK');
