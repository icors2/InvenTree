#!/usr/bin/env node
import assert from 'node:assert/strict';
import { quickCountManualPartShouldOfferUnknownSubmit } from '../src/components/quickcount/quickCountManualPartSearch.ts';

assert.equal(quickCountManualPartShouldOfferUnknownSubmit('', []), false);
assert.equal(quickCountManualPartShouldOfferUnknownSubmit('  ', []), false);

assert.equal(
  quickCountManualPartShouldOfferUnknownSubmit('UNKNOWN-PART-001', []),
  true
);

assert.equal(
  quickCountManualPartShouldOfferUnknownSubmit('EXAMPLE-1001', [
    { value: 1, data: { IPN: 'EXAMPLE-1002' } }
  ]),
  true
);

assert.equal(
  quickCountManualPartShouldOfferUnknownSubmit('example-1001', [
    { value: 1, data: { IPN: 'EXAMPLE-1001' } }
  ]),
  false
);

console.log('quickCountManualPartSearch.test.mjs: OK');
