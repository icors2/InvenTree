import { Html5QrcodeSupportedFormats } from 'html5-qrcode';

/** Symbologies used for shop-floor placard / label scanning (Quick Count). */
export const PLACARD_BARCODE_FORMATS: Html5QrcodeSupportedFormats[] = [
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.CODE_93,
  Html5QrcodeSupportedFormats.ITF,
  Html5QrcodeSupportedFormats.CODABAR,
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.QR_CODE,
  Html5QrcodeSupportedFormats.DATA_MATRIX,
  Html5QrcodeSupportedFormats.PDF_417,
  Html5QrcodeSupportedFormats.AZTEC
];

/** Default html5-qrcode symbology set when placard mode is off. */
export const DEFAULT_LEGACY_BARCODE_FORMATS: Html5QrcodeSupportedFormats[] = [
  Html5QrcodeSupportedFormats.QR_CODE,
  Html5QrcodeSupportedFormats.AZTEC,
  Html5QrcodeSupportedFormats.CODABAR,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.CODE_93,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.DATA_MATRIX,
  Html5QrcodeSupportedFormats.MAXICODE,
  Html5QrcodeSupportedFormats.ITF,
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.PDF_417,
  Html5QrcodeSupportedFormats.RSS_14,
  Html5QrcodeSupportedFormats.RSS_EXPANDED,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.UPC_EAN_EXTENSION
];

export const LEGACY_FULL_RES_FPS_PLACARD = 15;
export const LEGACY_FULL_RES_FPS_DEFAULT = 10;

export type CssQrRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function legacyFormatsForMode(
  placardScanMode: boolean
): Html5QrcodeSupportedFormats[] {
  return placardScanMode
    ? PLACARD_BARCODE_FORMATS
    : DEFAULT_LEGACY_BARCODE_FORMATS;
}

export function computeLegacyQrBoxDimensions(
  viewfinderWidth: number,
  viewfinderHeight: number,
  placardScanMode: boolean
): { width: number; height: number } {
  if (placardScanMode) {
    return {
      width: Math.min(Math.floor(viewfinderWidth * 0.95), 920),
      height: Math.min(Math.floor(viewfinderHeight * 0.45), 300)
    };
  }
  return { width: 250, height: 250 };
}

/** Centered scan box in viewfinder CSS pixels (matches html5-qrcode shaded region). */
export function computeLegacyShadedQrRegion(
  viewfinderWidth: number,
  viewfinderHeight: number,
  qrDimensions: { width: number; height: number }
): CssQrRegion {
  return {
    x: (viewfinderWidth - qrDimensions.width) / 2,
    y: (viewfinderHeight - qrDimensions.height) / 2,
    width: qrDimensions.width,
    height: qrDimensions.height
  };
}

export function mapCssQrRegionToVideoPixels(
  region: CssQrRegion,
  video: Pick<
    HTMLVideoElement,
    'videoWidth' | 'videoHeight' | 'clientWidth' | 'clientHeight'
  >
): CssQrRegion {
  if (!video.clientWidth || !video.clientHeight || !video.videoWidth) {
    return { ...region };
  }
  const widthRatio = video.videoWidth / video.clientWidth;
  const heightRatio = video.videoHeight / video.clientHeight;
  return {
    x: Math.round(region.x * widthRatio),
    y: Math.round(region.y * heightRatio),
    width: Math.round(region.width * widthRatio),
    height: Math.round(region.height * heightRatio)
  };
}

/**
 * Crop the scan-box region from the live video frame at native camera resolution.
 * html5-qrcode 2.3.8 downsamples this crop to CSS qrbox size before decode, which
 * breaks longer 1D shop labels; decoding this canvas avoids that loss.
 */
export function captureVideoRegionAtNativeResolution(
  video: HTMLVideoElement,
  regionCss: CssQrRegion
): HTMLCanvasElement | null {
  const region = mapCssQrRegionToVideoPixels(regionCss, video);
  if (region.width <= 0 || region.height <= 0) {
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = region.width;
  canvas.height = region.height;

  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return null;
  }

  context.drawImage(
    video,
    region.x,
    region.y,
    region.width,
    region.height,
    0,
    0,
    region.width,
    region.height
  );
  return canvas;
}

export function legacyFullResIntervalMs(placardScanMode: boolean): number {
  const fps = placardScanMode
    ? LEGACY_FULL_RES_FPS_PLACARD
    : LEGACY_FULL_RES_FPS_DEFAULT;
  return Math.max(1, Math.round(1000 / fps));
}

/** Run a full-frame fallback decode every N ticks (1-based counter). */
export const LEGACY_FULL_RES_FULL_FRAME_EVERY = 3;

export function shouldRunLegacyFullFrameFallback(tick: number): boolean {
  return tick > 0 && tick % LEGACY_FULL_RES_FULL_FRAME_EVERY === 0;
}

/** Capture the full video frame at native camera resolution. */
export function captureVideoFullFrameAtNativeResolution(
  video: HTMLVideoElement
): HTMLCanvasElement | null {
  if (!video.videoWidth || !video.videoHeight) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return null;
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}
