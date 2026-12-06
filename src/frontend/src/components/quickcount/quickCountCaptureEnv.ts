/** True for iPhone / iPad / iPod (including iPadOS desktop UA). */
export function isAppleMobileDevice(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) {
    return true;
  }
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

/**
 * iOS Safari does not support {@link ImageCapture} reliably; use canvas + live
 * {@code <video>} for snaps instead of one-shot streams or file capture.
 */
export function preferPreviewCanvasSnap(): boolean {
  return isAppleMobileDevice();
}

/** Always false for placard snap — {@link ImageCapture} often returns a stale buffer on Android Chrome. */
export function canTryImageCaptureOnLiveTrack(): boolean {
  return false;
}
