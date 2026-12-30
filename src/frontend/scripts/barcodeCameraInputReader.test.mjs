#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BARCODE_HTML5_READER_ELEMENT_ID } from '../src/components/barcodes/barcodeCameraInputReader.ts';

assert.equal(BARCODE_HTML5_READER_ELEMENT_ID, 'reader');

const frontendRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const componentPath = join(
  frontendRoot,
  'src/components/barcodes/BarcodeCameraInput.tsx'
);
const source = readFileSync(componentPath, 'utf8');

const readerBlock = source.match(
  /id=\{BARCODE_HTML5_READER_ELEMENT_ID\}[\s\S]*?\/>/
);
assert.ok(readerBlock, 'legacy reader mount must use BARCODE_HTML5_READER_ELEMENT_ID');
assert.doesNotMatch(
  readerBlock[0],
  />\s*\{/,
  'html5-qrcode reader element must stay empty for imperative DOM'
);

const placeholderSibling = source.match(
  /id=\{BARCODE_HTML5_READER_ELEMENT_ID\}[\s\S]*?\/>\s*\n\s*\{!scanningEnabled/
);
assert.ok(
  placeholderSibling,
  'scanner placeholder must render as a sibling overlay, not inside #reader'
);

console.log('barcodeCameraInputReader.test.mjs: OK');
