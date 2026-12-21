/**
 * html5-qrcode mounts its own DOM (including `<video>`) inside this element.
 * React must never render children into it — React 19 can clear `textContent`
 * on reconcile and detach the live preview.
 */
export const BARCODE_HTML5_READER_ELEMENT_ID = 'reader';