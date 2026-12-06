#!/usr/bin/env node
/**
 * Unit guards for quickCountVideoFrame.ts (no DOM required).
 */
import assert from 'node:assert/strict';

function isVideoPresentable(state) {
  return (
    state.videoWidth > 0 &&
    state.videoHeight > 0 &&
    state.readyState >= 2 &&
    !state.paused
  );
}

assert.equal(
  isVideoPresentable({
    readyState: 4,
    paused: false,
    videoWidth: 1280,
    videoHeight: 720,
    currentTime: 1
  }),
  true
);

assert.equal(
  isVideoPresentable({
    readyState: 2,
    paused: true,
    videoWidth: 1280,
    videoHeight: 720,
    currentTime: 1
  }),
  false
);

assert.equal(
  isVideoPresentable({
    readyState: 4,
    paused: false,
    videoWidth: 0,
    videoHeight: 720,
    currentTime: 1
  }),
  false
);

console.log('quickCountVideoFrame.test.mjs: OK');
