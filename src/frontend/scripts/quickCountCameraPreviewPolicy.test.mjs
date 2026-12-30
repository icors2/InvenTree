#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { shouldKeepQuickCountCameraPreviewActive } from '../src/components/quickcount/quickCountCameraPreviewPolicy.ts';

assert.equal(
  shouldKeepQuickCountCameraPreviewActive('camera', false),
  true,
  'Camera mode keeps the placard preview active'
);

assert.equal(
  shouldKeepQuickCountCameraPreviewActive('barcode', false),
  false,
  'Barcode / QR Scanner mode must release the placard camera unless photo snap is expanded'
);

assert.equal(
  shouldKeepQuickCountCameraPreviewActive('barcode', true),
  true,
  'Expanded placard photo snap may use the camera while on the barcode tab'
);

const quickCountPage = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'src/pages/stock/QuickCount.tsx'
  ),
  'utf8'
);
assert.match(
  quickCountPage,
  /countTabActive=\{activeTab === 'count'\}/,
  'Quick Count wires Count-tab activity into the shared scanner'
);

console.log('quickCountCameraPreviewPolicy.test.mjs: OK');
