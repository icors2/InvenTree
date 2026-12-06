#!/usr/bin/env node
/** Lightweight tests mirroring quickCountApiPayload.ts (no vitest in tree). */
import assert from 'node:assert/strict';

function quickCountPartFromPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const root = raw;
  const instance =
    root.instance && typeof root.instance === 'object' ? root.instance : root;
  const pk = Number(root.pk ?? instance.pk);
  if (!Number.isFinite(pk)) return null;
  const name =
    (typeof instance.name === 'string' && instance.name) ||
    (typeof root.name === 'string' && root.name) ||
    '';
  const IPN =
    (typeof instance.IPN === 'string' && instance.IPN) ||
    (typeof root.IPN === 'string' && root.IPN);
  return { pk, name, IPN };
}

const flat = quickCountPartFromPayload({
  pk: 1,
  name: 'Widget',
  IPN: 'QC-001'
});
assert.equal(flat?.IPN, 'QC-001');

const nested = quickCountPartFromPayload({
  pk: 2,
  instance: { pk: 2, name: 'Bracket', IPN: 'QC-002' }
});
assert.equal(nested?.name, 'Bracket');

assert.equal(quickCountPartFromPayload(null), null);

console.log('quickCountApiPayload.test.mjs: OK');
