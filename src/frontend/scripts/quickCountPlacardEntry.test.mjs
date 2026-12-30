#!/usr/bin/env node
/** Tests quickCountPlacardEntry.ts via Node type-stripping import. */
import assert from 'node:assert/strict';
import {
  allPlacardFieldsMissing,
  missingPlacardFields
} from '../src/components/quickcount/quickCountPlacardEntry.ts';

assert.deepEqual(
  missingPlacardFields({
    hasPart: true,
    hasLocation: true,
    hasOrder: false,
    hasQty: true
  }),
  ['order']
);

assert.deepEqual(allPlacardFieldsMissing(), [
  'part',
  'location',
  'order',
  'qty'
]);

console.log('quickCountPlacardEntry.test.mjs: OK');
