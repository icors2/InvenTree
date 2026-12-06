#!/usr/bin/env node
/**
 * Headless Chromium repro for Quick Count placard snap regressions (PR #11).
 *
 * 1) Stale frame: master path uses ImageCapture (mocked stale) while <video> shows
 *    a newer canvas.captureStream() frame — proves wrong API, not downscale.
 * 2) Retake: master retake calls performInPageSnap immediately — review UI never
 *    returns to live preview.
 *
 * After the fix: canvas-only snap matches live preview; retake clears review only.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HARNESS = path.join(__dirname, 'quickCountSnapRepro.harness.html');

async function runRepro() {
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream'
    ]
  });
  try {
    const page = await browser.newPage();
    await page.goto(`file://${HARNESS}`);
    const results = await page.evaluate(() => window.__runQuickCountSnapRepro());
    return results;
  } finally {
    await browser.close();
  }
}

const results = await runRepro();

console.log('Quick Count snap repro results:');
console.log(JSON.stringify(results, null, 2));

const { stale, retake } = results;

assert.equal(
  stale.master.path,
  'preview_image_capture',
  'master path should prefer ImageCapture on non-iOS'
);
assert.equal(
  stale.master.matchesLiveAtCapture,
  false,
  'BUG: master ImageCapture snap should NOT match live video at capture time (stale frame)'
);
assert.equal(
  stale.fixed.matchesLiveAtCapture,
  true,
  'FIX: canvas snap after waitForNextPresentedFrame should match live video at capture time'
);
assert.ok(
  (stale.downscale.rgbDeltaFromFixedSnap ?? 99) < 10,
  '1920px / 0.85 downscale should preserve live snap content (center RGB within tolerance)'
);
assert.equal(
  stale.downscale.jpegStillDistinctFromStaleMaster,
  true,
  'downscale runs on fresh canvas snap, not stale ImageCapture buffer'
);
assert.ok(
  (stale.master.liveFrameIndex ?? 0) > 5,
  'live preview should have advanced past the first frame before master snap'
);

assert.equal(retake.beforeRetake, true, 'setup: review visible after snap');
assert.equal(
  retake.afterRetakeMaster.inReview,
  true,
  'BUG: master retake immediately re-snaps — still in review'
);
assert.equal(
  retake.afterRetakeFixed.inReview,
  false,
  'FIX: retake should clear review without auto-snap'
);

console.log('quickCountSnapRepro.mjs: OK — root causes verified, fix expectations met');
