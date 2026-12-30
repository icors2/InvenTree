import type { Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { ZXingHtml5QrcodeDecoder } from 'html5-qrcode/esm/zxing-html5-qrcode-decoder.js';
import * as ZXing from 'html5-qrcode/third_party/zxing-js.umd';

const noopLogger = {
  log() {},
  warn() {},
  logError() {},
  logErrors() {}
};

function flipCanvasHorizontal(source: HTMLCanvasElement): HTMLCanvasElement {
  const flipped = document.createElement('canvas');
  flipped.width = source.width;
  flipped.height = source.height;
  const context = flipped.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return source;
  }
  context.translate(flipped.width, 0);
  context.scale(-1, 1);
  context.drawImage(source, 0, 0);
  return flipped;
}

export function createLegacyZxingDecoder(
  formats: Html5QrcodeSupportedFormats[],
  tryHarder = false
): ZXingHtml5QrcodeDecoder {
  const decoder = new ZXingHtml5QrcodeDecoder(formats, false, noopLogger);
  const internal = decoder as unknown as {
    hints?: Map<unknown, unknown>;
  };
  internal.hints?.set(ZXing.DecodeHintType.TRY_HARDER, tryHarder);
  return decoder;
}

export async function decodeCanvasWithOptionalFlip(
  decoder: ZXingHtml5QrcodeDecoder,
  canvas: HTMLCanvasElement,
  disableFlip: boolean
): Promise<string | null> {
  try {
    const result = await decoder.decodeAsync(canvas);
    return result.text ?? null;
  } catch {}

  if (disableFlip) {
    return null;
  }

  try {
    const flipped = flipCanvasHorizontal(canvas);
    const result = await decoder.decodeAsync(flipped);
    return result.text ?? null;
  } catch {
    return null;
  }
}
