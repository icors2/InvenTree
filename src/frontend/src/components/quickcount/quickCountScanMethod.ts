export type QuickCountPrimaryScanMethod = 'camera' | 'barcode';

export const QUICK_COUNT_PRIMARY_SCAN_METHOD_KEY =
  'quick-count-primary-scan-method';

export function isQuickCountPrimaryScanMethod(
  value: string | null | undefined
): value is QuickCountPrimaryScanMethod {
  return value === 'camera' || value === 'barcode';
}
