/**
 * Shop-floor placard barcode helpers (mirrors shop_floor_barcode.py).
 * Used for routing wedge/camera scans before hitting the API.
 */

export const DEFAULT_ORDER_REF_REGEX = '^[A-Z]{2,8}\\d{7}-\\d{3}-\\d{2,4}$';

export function normalizeBarcode(data: string): string {
  if (typeof data !== 'string') {
    return '';
  }
  return data.trim();
}

export function matchesOrderRef(
  barcodeData: string,
  regex: string = DEFAULT_ORDER_REF_REGEX
): boolean {
  const data = normalizeBarcode(barcodeData);
  if (!data) {
    return false;
  }
  try {
    return new RegExp(regex).exec(data)?.[0] === data;
  } catch {
    return false;
  }
}

/** Prefer the longest (most specific) MO/SO placard barcode. */
export function preferLongerOrderRef(
  current: string | undefined,
  next: string
): string {
  const normalized = normalizeBarcode(next);
  if (!current) {
    return normalized;
  }
  const existing = normalizeBarcode(current);
  return normalized.length > existing.length ? normalized : existing;
}

export type ShopFloorScanKind = 'order_ref' | 'needs_api';

export function classifyShopFloorScan(
  barcodeData: string,
  orderRegex: string = DEFAULT_ORDER_REF_REGEX
): ShopFloorScanKind {
  if (matchesOrderRef(barcodeData, orderRegex)) {
    return 'order_ref';
  }
  return 'needs_api';
}
