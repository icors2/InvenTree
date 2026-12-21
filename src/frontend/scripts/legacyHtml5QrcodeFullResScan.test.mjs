#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Html5QrcodeSupportedFormats } from 'html5-qrcode';

import {
  PLACARD_BARCODE_FORMATS,
  computeLegacyQrBoxDimensions,
  computeLegacyShadedQrRegion,
  mapCssQrRegionToVideoPixels,
  legacyFullResIntervalMs
} from '../src/components/barcodes/legacyHtml5QrcodeFullResScan.ts';

const requiredRetail = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E
];
for (const format of requiredRetail) {
  assert.ok(
    PLACARD_BARCODE_FORMATS.includes(format),
    `PLACARD_BARCODE_FORMATS must include retail 1D symbology ${format}`
  );
}

const placardBox = computeLegacyQrBoxDimensions(640, 360, true);
assert.equal(placardBox.width, 608);
assert.equal(placardBox.height, 162);

const region = computeLegacyShadedQrRegion(640, 360, placardBox);
assert.equal(region.x, 16);
assert.equal(region.y, 99);
assert.equal(region.width, 608);
assert.equal(region.height, 162);

const nativeRegion = mapCssQrRegionToVideoPixels(region, {
  clientWidth: 640,
  clientHeight: 360,
  videoWidth: 1280,
  videoHeight: 720
});
assert.equal(nativeRegion.width, 1216);
assert.equal(nativeRegion.height, 324);
assert.equal(nativeRegion.x, 32);
assert.equal(nativeRegion.y, 198);

assert.equal(legacyFullResIntervalMs(true), 67);
assert.equal(legacyFullResIntervalMs(false), 100);

const cameraInputPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'src/components/barcodes/BarcodeCameraInput.tsx'
);
const cameraInputSource = readFileSync(cameraInputPath, 'utf8');
assert.match(
  cameraInputSource,
  /startLegacyFullResDetectLoop/,
  'legacy fallback must run a full-resolution decode loop'
);
assert.match(
  cameraInputSource,
  /scanner\.pause\(false\)/,
  'built-in html5-qrcode decode must be paused while preview keeps running'
);

console.log('legacyHtml5QrcodeFullResScan.test.mjs: OK');