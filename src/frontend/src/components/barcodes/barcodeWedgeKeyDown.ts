import type { KeyboardEvent } from 'react';

/** Control characters some wedge scanners send with Ctrl held. */
const BarcodeControlKeys: Record<string, string> = {
  KeyD: String.fromCharCode(4),
  BracketRight: String.fromCharCode(29),
  Digit6: String.fromCharCode(30)
};

export function isBarcodeSubmitKey(key: string): boolean {
  return key === 'Enter' || key === String.fromCharCode(4);
}

/**
 * Keyboard-wedge helper for controlled text fields (Enter / EOT submits;
 * optional Ctrl+key inserts scanner control characters).
 */
export function handleBarcodeWedgeKeyDown(
  event: KeyboardEvent<HTMLInputElement>,
  value: string,
  setValue: (next: string) => void,
  onSubmit: (submitted: string) => void
): void {
  const key = event.key;

  if (event.ctrlKey && event.code in BarcodeControlKeys) {
    event.preventDefault();
    setValue(value + BarcodeControlKeys[event.code]);
    return;
  }

  if (isBarcodeSubmitKey(key)) {
    event.preventDefault();
    const submitted =
      event.currentTarget?.value !== undefined
        ? event.currentTarget.value
        : value;
    onSubmit(submitted);
  }
}
