#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  FALLBACK_VIDEO_CONSTRAINTS_ENV,
  getPlacardCaptureMediaStream,
  isOverconstrainedMediaError,
  meetsMinCaptureResolution,
  videoConstraintsForPlacardCapture
} from '../src/components/quickcount/quickCountCameraStream.ts';

assert.equal(meetsMinCaptureResolution(1920, 1080), true);
assert.equal(meetsMinCaptureResolution(1280, 720), true);
assert.equal(meetsMinCaptureResolution(640, 480), false);
assert.equal(meetsMinCaptureResolution(1080, 1920), true);

const ideals = videoConstraintsForPlacardCapture();
assert.equal(ideals.width?.ideal, 1920);
assert.equal(ideals.height?.ideal, 1920);
assert.equal(ideals.width?.min, undefined);
assert.equal(ideals.height?.min, undefined);

assert.equal(isOverconstrainedMediaError({ name: 'OverconstrainedError' }), true);
assert.equal(
  isOverconstrainedMediaError({ name: 'ConstraintNotSatisfiedError' }),
  true
);
assert.equal(isOverconstrainedMediaError({ name: 'NotAllowedError' }), false);

let callIndex = 0;
const mockGetUserMedia = async (constraints) => {
  callIndex += 1;
  if (callIndex === 1) {
    const err = new Error('over');
    err.name = 'OverconstrainedError';
    throw err;
  }
  if (callIndex === 2) {
    assert.deepEqual(constraints, {
      video: FALLBACK_VIDEO_CONSTRAINTS_ENV,
      audio: false
    });
    const err = new Error('over again');
    err.name = 'OverconstrainedError';
    throw err;
  }
  assert.deepEqual(constraints, { video: true, audio: false });
  return { getVideoTracks: () => [{ readyState: 'live' }] };
};

const stream = await getPlacardCaptureMediaStream(mockGetUserMedia);
assert.ok(stream.getVideoTracks()[0]);
assert.equal(callIndex, 3);

await assert.rejects(
  () =>
    getPlacardCaptureMediaStream(async () => {
      const err = new Error('denied');
      err.name = 'NotAllowedError';
      throw err;
    }),
  (err) => err.name === 'NotAllowedError'
);

console.log('quickCountCameraStream.test.mjs: OK');
