#!/usr/bin/env node
import assert from 'node:assert/strict';

const MIN_CAPTURE_LONG_EDGE = 1280;

function captureLongEdge(width, height) {
  return Math.max(width, height);
}

function meetsMinCaptureResolution(width, height) {
  return captureLongEdge(width, height) >= MIN_CAPTURE_LONG_EDGE;
}

assert.equal(meetsMinCaptureResolution(1920, 1080), true);
assert.equal(meetsMinCaptureResolution(1280, 720), true);
assert.equal(meetsMinCaptureResolution(640, 480), false);
assert.equal(meetsMinCaptureResolution(1080, 1920), true);

console.log('quickCountCameraStream.test.mjs: OK');
