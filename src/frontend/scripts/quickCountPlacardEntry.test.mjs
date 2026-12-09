#!/usr/bin/env node
/** Mirrors quickCountPlacardEntry.ts */
import assert from 'node:assert/strict';

function missingPlacardFields(presence) {
  const missing = [];
  if (!presence.hasPart) missing.push('part');
  if (!presence.hasLocation) missing.push('location');
  if (!presence.hasOrder) missing.push('order');
  if (!presence.hasQty) missing.push('qty');
  return missing;
}

assert.deepEqual(
  missingPlacardFields({
    hasPart: true,
    hasLocation: true,
    hasOrder: false,
    hasQty: true
  }),
  ['order']
);

assert.deepEqual(
  missingPlacardFields({
    hasPart: false,
    hasLocation: false,
    hasOrder: false,
    hasQty: false
  }),
  ['part', 'location', 'order', 'qty']
);

console.log('quickCountPlacardEntry.test.mjs: OK');