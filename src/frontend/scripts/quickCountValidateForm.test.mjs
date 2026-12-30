#!/usr/bin/env node
/** Mirrors quickCountValidateForm.ts for manual Quick Count entry without scan/MO. */
import assert from 'node:assert/strict';
import {
  quickCountCanCommit,
  quickCountCanCommitSubtract,
  quickCountValidateForm
} from '../src/components/quickcount/quickCountValidateForm.ts';

const messages = {
  selectPart: 'select-part',
  subtractNeedsPart: 'subtract-needs-part',
  selectLocation: 'select-location',
  positiveQuantity: 'positive-qty'
};

const base = {
  partPk: 100,
  unknownPartIpn: null,
  locationPk: 5,
  quantity: 2
};

assert.equal(quickCountValidateForm(base, 'add', messages), null);
assert.equal(quickCountValidateForm(base, 'subtract', messages), null);
assert.equal(quickCountCanCommit(base), true);
assert.equal(quickCountCanCommitSubtract(base), true);

assert.equal(
  quickCountValidateForm(
    { ...base, partPk: null, unknownPartIpn: null },
    'add',
    messages
  ),
  messages.selectPart
);

const pending = {
  partPk: null,
  unknownPartIpn: 'EXAMPLE-1001',
  locationPk: 5,
  quantity: 1
};
assert.equal(quickCountValidateForm(pending, 'add', messages), null);
assert.equal(quickCountCanCommit(pending), true);
assert.equal(quickCountCanCommitSubtract(pending), false);
assert.equal(
  quickCountValidateForm(pending, 'subtract', messages),
  messages.subtractNeedsPart
);

const manualNoMo = {
  partPk: 42,
  unknownPartIpn: null,
  locationPk: 9,
  quantity: 3
};
assert.equal(quickCountValidateForm(manualNoMo, 'add', messages), null);
assert.equal(quickCountValidateForm(manualNoMo, 'subtract', messages), null);

assert.equal(
  quickCountValidateForm(
    { ...manualNoMo, locationPk: null },
    'add',
    messages
  ),
  messages.selectLocation
);

console.log('quickCountValidateForm.test.mjs: OK');
