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
