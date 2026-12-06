#!/usr/bin/env node
import assert from 'node:assert/strict';

function appendSnapClientMeta(form, meta) {
  if (!meta || Object.keys(meta).length === 0) {
    return;
  }
  form.append('snap_client_meta', JSON.stringify(meta));
}

const form = new Map();
const recording = {
  append(key, value) {
    form.set(key, value);
  }
};
appendSnapClientMeta(recording, { captureWidth: 1920, square: true });
assert.ok(form.has('snap_client_meta'));
const parsed = JSON.parse(form.get('snap_client_meta'));
assert.equal(parsed.captureWidth, 1920);

console.log('quickCountSnapClientMeta.test.mjs: OK');
