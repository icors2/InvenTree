/**
 * html5-qrcode mounts its own DOM (including `<video>`) inside this element.
 * React must never render children into it — React 19 can clear `textContent`
 * on reconcile and detach the live preview.
 */
export const BARCODE_HTML5_READER_ELEMENT_ID = 'reader';

const SCANNER_PAUSED_LABEL = 'Scanner paused';

/** Hide html5-qrcode paused banner while our full-resolution decode loop runs. */
export function hideHtml5QrcodeScannerPausedOverlay(
  readerElementId = BARCODE_HTML5_READER_ELEMENT_ID
): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.getElementById(readerElementId);
  if (!root) {
    return;
  }
  for (const child of root.children) {
    if (
      child instanceof HTMLDivElement &&
      child.innerText.trim() === SCANNER_PAUSED_LABEL
    ) {
      child.style.display = 'none';
    }
  }
}
