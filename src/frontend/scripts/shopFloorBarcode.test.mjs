#!/usr/bin/env node
/** Tests parseStructuredPlacardQr MO: handling (explicit label bypasses ORDER_REF_REGEX). */
import assert from 'node:assert/strict';
import {
  DEFAULT_ORDER_REF_REGEX,
  parseStructuredPlacardQr
} from '../lib/functions/shopFloorBarcode.ts';

const hyphenated = parseStructuredPlacardQr(
  'PN:EXAMPLE-1001-A|MO:MO-000123-001|QTY:1',
  DEFAULT_ORDER_REF_REGEX
);
assert.equal(hyphenated?.mo, 'MO-000123-001');

const noHyphen = parseStructuredPlacardQr(
  'PN:EXAMPLE-1001-A|MO:MO000999999|QTY:12',
  DEFAULT_ORDER_REF_REGEX
);
assert.equal(noHyphen?.mo, 'MO000999999');

const wouldFailRegex = parseStructuredPlacardQr(
  'PN:EXAMPLE-1001-A|MO:NOT-VALID|QTY:12',
  DEFAULT_ORDER_REF_REGEX
);
assert.equal(wouldFailRegex?.mo, 'NOT-VALID');

console.log('shopFloorBarcode.test.mjs: OK');
