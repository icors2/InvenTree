#!/usr/bin/env node
/**
 * Fail when Quick Count user-visible strings are missing from the English catalog.
 * Run after `yarn extract` (also used post-compile in CI-ish local checks).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const poPath = join(root, 'src/locales/en/messages.po');
const po = readFileSync(poPath, 'utf8');

const requiredMsgids = [
  'Stock added',
  'Stock removed',
  'MO/SO fallback',
  'Not enough stock',
  'Requested {0}, but only {1} available at this location for this part.',
  'Snap placard',
  'Snap location',
  'Snap MO/SO',
  'Retake photo',
  'Camera timed out',
  'Count anyway and flag for admin',
  'Flagged for review',
  'Subtract needs an existing part in the database',
  'Read from text — check it',
  'Find',
  'Count',
  'Part number',
  'MO/SO',
  'Location',
  'Search',
  'Part IPN',
  'Location name',
  'Pending review',
  'Type to search in-stock bins by part number, MO/SO, or location. Tap a row to open Quick Count for that bin.',
  'Type a value to search.',
  'No matching parts found for this search.',
  'Matching parts exist, but none have in-stock quantity on hand.',
  'Mock',
  'No MO/SO',
  'System quantity at this bin: {systemQtyHint} (enter your physical count below).'
];

const requiredFragments = ['Read \\"{hint}\\" — enter MO if correct'];

const missing = requiredMsgids.filter((msgid) => {
  const needle = `msgid "${msgid}"`;
  return !po.includes(needle);
});

for (const fragment of requiredFragments) {
  if (!po.includes(fragment)) {
    missing.push(fragment.replace(/\\"/g, '"'));
  }
}

if (missing.length > 0) {
  console.error('Missing Lingui msgids in en/messages.po:\n');
  for (const msgid of missing) {
    console.error(`  - ${msgid}`);
  }
  console.error('\nRun: yarn extract && yarn compile');
  process.exit(1);
}

console.log('Quick Count Lingui catalog OK');
