import type { QuickCountPrimaryScanMethod } from './quickCountScanMethod';

/**
 * Quick Count may only hold one placard camera {@link MediaStream} at a time.
 * The live preview must not run alongside the Barcode / QR Scanner tab unless
 * the user explicitly expands placard photo snap.
 */
export function shouldKeepQuickCountCameraPreviewActive(
  primaryScanMethod: QuickCountPrimaryScanMethod,
  placardCameraExpanded: boolean
): boolean {
  return primaryScanMethod === 'camera' || placardCameraExpanded;
}
