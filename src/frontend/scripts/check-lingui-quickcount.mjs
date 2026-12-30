#!/usr/bin/env node
/**
 * Fail when Quick Count user-visible strings are missing or not compiled for English.
 * Run after `yarn extract` (also used post-compile in CI-ish local checks).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { generateMessageId } = require('@lingui/message-utils/generateMessageId');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const poPath = join(root, 'src/locales/en/messages.po');
const po = readFileSync(poPath, 'utf8');

const QUICK_COUNT_PO_MARKERS = [
  'pages/stock/QuickCount.tsx',
  'components/quickcount/',
  'components/barcodes/BarcodeCameraInput.tsx'
];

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
  'Move Location',
  'Count',
  'Move another location',
  'Move complete',
  'Start over',
  'Move',
  'Sub-locations',
  '1. Source location',
  '2. Destination location',
  '3. Confirm move',
  'Scan the source location barcode or QR code, then the destination. Review the list before confirming — only items stored directly in the source bin move (not sub-locations).',
  'Source and destination must be different locations.',
  'This location has no in-stock items to move.',
  'The destination is a parent location and cannot hold stock directly.',
  'Could not load move preview.',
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
  'System quantity at this bin: {systemQtyHint} (enter your physical count below).',
  'OF: {0}',
  'OP: {0}',
  'Due: {0}',
  'Part not read from placard — type or scan IPN',
  'Location not read from placard — type or scan',
  'MO/SO not read from placard — type or scan',
  'Quantity not read from placard — enter count',
  'any field',
  'Camera',
  'Barcode / QR Scanner',
  'Hide placard photo snap',
  'Snap placard photo instead',
  'Scan structured placard QR codes or standard barcodes with the live scanner above, or use a handheld wedge scanner in the input field.',
  'Part (IPN)',
  'Part',
  'Select or enter a part first',
  'Search by name or IPN, or type an unknown IPN and press Enter',
  'Part not read from placard — search or type IPN',
  'Select a part above to add stock, or use Subtract after you pick an existing part from search.',
  'For initial counts without placards, search for a part and location below, then Add or Subtract. Scanning, placard photos, and MO/SO are optional. Location is remembered between parts.'
];

const requiredFragments = ['Read \\"{orderRefTextHint}\\" — enter MO if correct'];

function unpoString(raw) {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function parseSimplePoMsgid(block) {
  const match = block.match(/^msgid "((?:[^"\\]|\\.)*)"/m);
  return match ? unpoString(match[1]) : '';
}

function parseSimplePoMsgstr(block) {
  const match = block.match(/^msgstr "((?:[^"\\]|\\.)*)"/m);
  return match ? unpoString(match[1]) : '';
}

function quickCountMsgidsFromPo(poText) {
  const seen = new Set();
  const msgids = [];
  for (const block of poText.split('\n\n')) {
    if (!QUICK_COUNT_PO_MARKERS.some((marker) => block.includes(marker))) {
      continue;
    }
    const msgid = parseSimplePoMsgid(block);
    if (!msgid || seen.has(msgid)) {
      continue;
    }
    seen.add(msgid);
    msgids.push(msgid);
  }
  return msgids;
}

function loadCompiledEnMessages() {
  const result = spawnSync(
    'npx',
  [
      '--yes',
      'tsx',
      '-e',
      "import { messages } from './src/locales/en/messages.ts'; process.stdout.write(JSON.stringify(messages));"
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout);
    throw new Error('Failed to load compiled en/messages.ts');
  }
  return JSON.parse(result.stdout);
}

const missingPo = requiredMsgids.filter((msgid) => {
  const needle = `msgid "${msgid}"`;
  return !po.includes(needle);
});

for (const fragment of requiredFragments) {
  if (!po.includes(fragment)) {
    missingPo.push(fragment.replace(/\\"/g, '"'));
  }
}

const emptyEnglish = [];
for (const block of po.split('\n\n')) {
  if (!QUICK_COUNT_PO_MARKERS.some((marker) => block.includes(marker))) {
    continue;
  }
  const msgid = parseSimplePoMsgid(block);
  if (!msgid) {
    continue;
  }
  const msgstr = parseSimplePoMsgstr(block);
  if (!msgstr) {
    emptyEnglish.push(msgid);
  }
}

const compile = spawnSync(
  'npx',
  ['lingui', 'compile', '--typescript'],
  { cwd: root, encoding: 'utf8' }
);
if (compile.status !== 0) {
  console.error(compile.stderr || compile.stdout);
  process.exit(1);
}

let compiledMessages;
try {
  compiledMessages = loadCompiledEnMessages();
} catch (err) {
  console.error(String(err));
  console.error('\nRun: yarn extract && yarn compile');
  process.exit(1);
}

const msgidsToVerify = [
  ...new Set([...requiredMsgids, ...quickCountMsgidsFromPo(po)])
];

const missingCompiled = msgidsToVerify.filter((msgid) => {
  const id = generateMessageId(msgid);
  return !compiledMessages[id];
});

const errors = [];
if (missingPo.length > 0) {
  errors.push(
    `Missing Lingui msgids in en/messages.po (${missingPo.length}):`,
    ...missingPo.map((msgid) => `  - ${msgid}`)
  );
}
if (emptyEnglish.length > 0) {
  errors.push(
    `Quick Count msgids without English msgstr (${emptyEnglish.length}):`,
    ...emptyEnglish.map((msgid) => `  - ${msgid}`)
  );
}
if (missingCompiled.length > 0) {
  errors.push(
    `Missing compiled English translations in en/messages.ts (${missingCompiled.length}):`,
    ...missingCompiled.map((msgid) => `  - ${msgid}`)
  );
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  console.error('\nRun: yarn extract && yarn compile');
  process.exit(1);
}

console.log('Quick Count Lingui catalog OK');
