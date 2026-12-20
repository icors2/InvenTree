/**
 * Shop-floor placard barcode helpers (mirrors shop_floor_barcode.py).
 * Used for routing wedge/camera scans before hitting the API.
 */

export const DEFAULT_ORDER_REF_REGEX =
  '^[A-Z]{2,8}\\d{6,7}-\\d{3}(?:-\\d{2,4})?$';

export function normalizeBarcode(data: string): string {
  if (typeof data !== 'string') {
    return '';
  }
  return data.trim();
}

/** Trim and remove Code 39 start/stop asterisks from scanner output. */
export function sanitizeScannedBarcode(data: string): string {
  const trimmed = normalizeBarcode(data);
  return trimmed.replace(/^\*+|\*+$/g, '');
}

/** Normalize placard text for order-ref regex matching. */
export function normalizeOrderRefCandidate(data: string): string {
  return sanitizeScannedBarcode(data).toUpperCase();
}

export function matchesOrderRef(
  barcodeData: string,
  regex: string = DEFAULT_ORDER_REF_REGEX
): boolean {
  const data = normalizeOrderRefCandidate(barcodeData);
  if (!data) {
    return false;
  }
  try {
    return new RegExp(regex).exec(data)?.[0] === data;
  } catch {
    return false;
  }
}

/**
 * If raw scan text is an MO/SO placard barcode, return normalized order ref.
 */
export function extractOrderRefFromScan(
  barcodeData: string,
  regex: string = DEFAULT_ORDER_REF_REGEX
): string | null {
  const data = normalizeOrderRefCandidate(barcodeData);
  if (!data) {
    return null;
  }
  if (matchesOrderRef(data, regex)) {
    return data;
  }
  return null;
}

/** Prefer the longest (most specific) MO/SO placard barcode. */
export function preferLongerOrderRef(
  current: string | undefined,
  next: string
): string {
  const normalized = normalizeOrderRefCandidate(next);
  if (!current) {
    return normalized;
  }
  const existing = normalizeOrderRefCandidate(current);
  return normalized.length > existing.length ? normalized : existing;
}

export type ShopFloorScanKind = 'order_ref' | 'needs_api';

export function classifyShopFloorScan(
  barcodeData: string,
  orderRegex: string = DEFAULT_ORDER_REF_REGEX
): ShopFloorScanKind {
  if (extractOrderRefFromScan(barcodeData, orderRegex)) {
    return 'order_ref';
  }
  return 'needs_api';
}

const KNOWN_PLACARD_QR_KEYS = new Set([
  'V',
  'PN',
  'MO',
  'QTY',
  'OF',
  'OP',
  'DUE'
]);

const PLACARD_QR_MARKER = /(?:^|\|)\s*(?:V|PN|MO|QTY|OF|OP|DUE)\s*:/i;
const PLACARD_QR_SEGMENT = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/;
const PLACARD_QR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ParsedStructuredPlacardQr = {
  pn: string;
  mo?: string;
  qty?: number;
  of?: string;
  op?: string;
  due?: string;
  v?: string;
};

export function looksLikeStructuredPlacardQr(text: string): boolean {
  const data = sanitizeScannedBarcode(text);
  if (!data) {
    return false;
  }
  if (!data.includes('|')) {
    return /^PN\s*:/i.test(data);
  }
  return PLACARD_QR_MARKER.test(data);
}

function parsePlacardQty(raw: string): number | undefined {
  const value = raw.trim();
  if (!value || !/^\d+$/.test(value)) {
    return undefined;
  }
  const qty = Number.parseInt(value, 10);
  if (!Number.isFinite(qty) || qty <= 0 || qty > 999_999) {
    return undefined;
  }
  return qty;
}

function parsePlacardDue(raw: string): string | undefined {
  const value = raw.trim();
  if (!PLACARD_QR_DATE.test(value)) {
    return undefined;
  }
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number.parseInt(yearText, 10);
  const month = Number.parseInt(monthText, 10);
  const day = Number.parseInt(dayText, 10);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return undefined;
  }
  return value;
}

/** Parse pipe-delimited placard QR text; undefined when not a valid payload. */
export function parseStructuredPlacardQr(
  text: string,
  _orderRegex: string = DEFAULT_ORDER_REF_REGEX
): ParsedStructuredPlacardQr | undefined {
  const data = sanitizeScannedBarcode(text);
  if (!data || !looksLikeStructuredPlacardQr(data)) {
    return undefined;
  }

  const segments = data
    .split('|')
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length === 0) {
    return undefined;
  }

  const fields = new Map<string, string>();
  for (const segment of segments) {
    const match = PLACARD_QR_SEGMENT.exec(segment);
    if (!match) {
      return undefined;
    }
    const key = match[1].trim().toUpperCase();
    const value = match[2].trim();
    if (!KNOWN_PLACARD_QR_KEYS.has(key)) {
      continue;
    }
    if (!value) {
      return undefined;
    }
    fields.set(key, value);
  }

  const pn = fields.get('PN');
  if (!pn) {
    return undefined;
  }

  const parsed: ParsedStructuredPlacardQr = { pn };
  const mo = fields.get('MO');
  if (mo) {
    const normalizedMo = normalizeOrderRefCandidate(mo);
    if (normalizedMo) {
      parsed.mo = normalizedMo;
    }
  }
  const qty = fields.get('QTY');
  if (qty !== undefined) {
    const parsedQty = parsePlacardQty(qty);
    if (parsedQty !== undefined) {
      parsed.qty = parsedQty;
    }
  }
  if (fields.has('OF')) {
    parsed.of = fields.get('OF');
  }
  if (fields.has('OP')) {
    parsed.op = fields.get('OP');
  }
  const due = fields.get('DUE');
  if (due !== undefined) {
    const parsedDue = parsePlacardDue(due);
    if (parsedDue) {
      parsed.due = parsedDue;
    }
  }
  if (fields.has('V')) {
    parsed.v = fields.get('V');
  }

  return parsed;
}
