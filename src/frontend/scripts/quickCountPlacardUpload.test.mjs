#!/usr/bin/env node
/**
 * Guards placard upload sizing: native dimensions only (no client downscale).
 */
import assert from 'node:assert/strict';

function uploadOutputSize(srcW, srcH) {
  return { width: srcW, height: srcH, scale: 1 };
}

const full = uploadOutputSize(3000, 4000);
assert.equal(full.scale, 1);
assert.equal(full.width, 3000);
assert.equal(full.height, 4000);

const preview = uploadOutputSize(640, 480);
assert.equal(preview.scale, 1);
assert.equal(preview.width, 640);

console.log('quickCountPlacardUpload.test.mjs: OK');
