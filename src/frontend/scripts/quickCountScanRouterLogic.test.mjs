#!/usr/bin/env node
/** Tests MO + part + qty autofill routing for Quick Count barcodes. */
import assert from 'node:assert/strict';

import { processQuickCountBarcodes } from '../src/hooks/quickCountScanRouterLogic.ts';

const FAB_ORDER = 'FAB0099001-001-0101';

function harness(overrides = {}) {
  const calls = {
    orders: [],
    parts: [],
    qtys: [],
    errors: [],
    unknowns: []
  };
  const deps = {
    setOrderRef: (fn) => {
      calls.orders.push(fn(''));
    },
    applyPartFromApi: (part) => {
      calls.parts.push(part);
    },
    applyLocationPk: () => {},
    setScanError: (msg) => {
      calls.errors.push(msg);
    },
    setUnknownPartIpn: (ipn) => {
      calls.unknowns.push(ipn);
    },
    focusQuantity: () => {},
    hasPart: () => false,
    canAutofillQty: () => true,
    ...overrides
  };
  return { calls, deps };
}

{
  const { calls, deps } = harness({
    postBarcode: async () => ({
      order_ref: FAB_ORDER,
      part: { pk: 1, name: 'Example', IPN: 'EXAMPLE-1001-A' },
      qty: 42
    })
  });
  const matched = await processQuickCountBarcodes([FAB_ORDER], 'placard', deps);
  assert.equal(matched, true);
  assert.equal(calls.parts.length, 1);
  assert.equal(calls.qtys?.length ?? 0, 0);
  assert.deepEqual(calls.orders, [FAB_ORDER]);
  assert.equal(calls.errors[0], undefined);
}

{
  const { calls, deps } = harness({
    applyQuantityFromScan: (qty) => {
      calls.qtys.push(qty);
    },
    postBarcode: async () => ({
      order_ref: FAB_ORDER,
      part: { pk: 1, name: 'Example', IPN: 'EXAMPLE-1001-A' },
      qty: 42
    })
  });
  await processQuickCountBarcodes([FAB_ORDER], 'placard', deps);
  assert.deepEqual(calls.qtys, [42]);
}

{
  const { calls, deps } = harness({
    hasPart: () => true,
    postBarcode: async () => ({
      order_ref: FAB_ORDER,
      part: { pk: 1, name: 'Example', IPN: 'EXAMPLE-1001-A' },
      qty: 42
    })
  });
  await processQuickCountBarcodes([FAB_ORDER], 'placard', deps);
  assert.equal(calls.parts.length, 0);
  assert.deepEqual(calls.orders, [FAB_ORDER]);
}

{
  const { calls, deps } = harness({
    canAutofillQty: () => false,
    applyQuantityFromScan: (qty) => {
      calls.qtys.push(qty);
    },
    postBarcode: async () => ({
      order_ref: FAB_ORDER,
      qty: 42
    })
  });
  await processQuickCountBarcodes([FAB_ORDER], 'placard', deps);
  assert.equal(calls.qtys.length, 0);
}

{
  const { calls, deps } = harness({
    postBarcode: async () => {
      throw new Error('network');
    }
  });
  await processQuickCountBarcodes([FAB_ORDER], 'placard', deps);
  assert.deepEqual(calls.orders, [FAB_ORDER]);
  assert.equal(calls.errors[0], undefined);
}

{
  const { calls, deps } = harness({
    postBarcode: async () => ({ order_ref: FAB_ORDER })
  });
  await processQuickCountBarcodes([FAB_ORDER], 'placard', deps);
  assert.deepEqual(calls.orders, [FAB_ORDER]);
  assert.equal(calls.parts.length, 0);
}

console.log('quickCountScanRouterLogic.test.mjs: OK');
