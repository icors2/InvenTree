import {
  type ParsedStructuredPlacardQr,
  extractOrderRefFromScan,
  parseStructuredPlacardQr,
  preferLongerOrderRef,
  sanitizeScannedBarcode
} from '@lib/functions/shopFloorBarcode';
import type { QuickCountScanTarget } from '../components/quickcount/QuickCountScannerContext';
import type { QuickCountBarcodeResult } from './UseQuickCountBarcode';
import { quickCountPartFromPayload } from './quickCountApiPayload';

export type QuickCountScanRouterDeps = {
  setOrderRef: (updater: (current: string) => string) => void;
  applyPartFromApi: (part: unknown) => void;
  applyLocationPk: (pk: number) => void;
  setScanError: (msg: string | undefined) => void;
  setUnknownPartIpn: (ipn: string | null) => void;
  focusQuantity: () => void;
  applyPlacardQrMeta?: (meta: ParsedStructuredPlacardQr) => void;
  applyQuantityFromScan?: (qty: number) => void;
  /** When true, skip autofill part from scans (part field already set). */
  hasPart?: () => boolean;
  /** When false, skip autofill quantity from scans (operator edited qty). */
  canAutofillQty?: () => boolean;
  postBarcode?: (barcode: string) => Promise<QuickCountBarcodeResult>;
  formatUnmatchedPartError?: (ipn: string) => string;
};

export async function processQuickCountBarcodes(
  rawBarcodes: string[],
  target: QuickCountScanTarget,
  deps: QuickCountScanRouterDeps
): Promise<boolean> {
  const postBarcode =
    deps.postBarcode ??
    (await import('./UseQuickCountBarcode')).postQuickCountBarcode;

  const {
    setOrderRef,
    applyPartFromApi,
    applyLocationPk,
    setScanError,
    setUnknownPartIpn,
    focusQuantity,
    applyPlacardQrMeta,
    applyQuantityFromScan,
    hasPart = () => false,
    canAutofillQty = () => true,
    formatUnmatchedPartError = (ipn) => `No part with IPN ${ipn}`
  } = deps;

  const barcodes = [
    ...new Set(
      rawBarcodes.map(sanitizeScannedBarcode).filter((value) => !!value)
    )
  ];

  if (barcodes.length === 0) {
    return false;
  }

  setScanError(undefined);
  setUnknownPartIpn(null);

  let mergedOrder: string | null = null;
  let matchedTarget = false;
  const apiCandidates: string[] = [];

  const foldOrder = (value: string) => {
    mergedOrder = preferLongerOrderRef(mergedOrder ?? undefined, value);
    if (target === 'order' || target === 'placard') {
      matchedTarget = true;
    }
  };

  const tryApplyPart = (partPayload: unknown) => {
    if (target !== 'placard' && target !== 'part') {
      return;
    }
    if (hasPart() && target !== 'part') {
      return;
    }
    const normalized = quickCountPartFromPayload(partPayload);
    if (normalized) {
      applyPartFromApi(normalized);
      if (target === 'part') {
        matchedTarget = true;
      }
    }
  };

  const tryApplyQty = (qty: number | undefined) => {
    if (
      qty !== undefined &&
      qty > 0 &&
      applyQuantityFromScan &&
      canAutofillQty()
    ) {
      applyQuantityFromScan(qty);
    }
  };

  const applyBarcodeApiPayload = (data: QuickCountBarcodeResult) => {
    if (data.error) {
      return;
    }

    if (data.order_ref && (target === 'order' || target === 'placard')) {
      const normalized =
        extractOrderRefFromScan(data.order_ref) ?? data.order_ref;
      foldOrder(normalized);
    }

    tryApplyQty(data.qty);

    if (data.part) {
      tryApplyPart(data.part);
    }

    if (
      data.unmatched_part_ipn &&
      (target === 'placard' || target === 'part')
    ) {
      setUnknownPartIpn(data.unmatched_part_ipn);
      setScanError(formatUnmatchedPartError(data.unmatched_part_ipn));
      if (target === 'part') {
        matchedTarget = true;
      }
      return;
    }

    if (
      data.stocklocation?.pk &&
      (target === 'location' ||
        target === 'move_source' ||
        target === 'move_destination')
    ) {
      applyLocationPk(data.stocklocation.pk);
      matchedTarget = true;
    } else if (data.stocklocation?.pk && target === 'placard') {
      applyLocationPk(data.stocklocation.pk);
    }
  };

  for (const barcode of barcodes) {
    const placardQr =
      target === 'placard' || target === 'order'
        ? parseStructuredPlacardQr(barcode)
        : undefined;
    if (placardQr) {
      const data = await postBarcode(barcode);
      if (!data.error) {
        tryApplyPart(data.part);
        if (data.order_ref) {
          foldOrder(data.order_ref);
        }
        tryApplyQty(data.qty);
        if (data.placard_qr && data.qr) {
          applyPlacardQrMeta?.({
            pn: data.part?.IPN ?? placardQr.pn,
            mo: data.order_ref ?? placardQr.mo,
            qty: data.qty ?? placardQr.qty,
            of: data.qr.of ?? placardQr.of,
            op: data.qr.op ?? placardQr.op,
            due: data.qr.due ?? placardQr.due,
            v: data.qr.v ?? placardQr.v
          });
        } else {
          applyPlacardQrMeta?.(placardQr);
        }

        if (target === 'placard') {
          matchedTarget = true;
        } else if (target === 'order' && data.order_ref) {
          matchedTarget = true;
        }
      }
      continue;
    }

    const order = extractOrderRefFromScan(barcode);
    const wantsMoLookup =
      Boolean(order) &&
      (target === 'placard' || target === 'order') &&
      (!hasPart() || canAutofillQty());

    if (
      order &&
      target !== 'location' &&
      target !== 'part' &&
      target !== 'move_source' &&
      target !== 'move_destination'
    ) {
      if (wantsMoLookup) {
        apiCandidates.push(barcode);
      } else {
        foldOrder(order);
      }
    } else if (target !== 'order') {
      apiCandidates.push(barcode);
    }
  }

  for (const barcode of apiCandidates) {
    const localOrder =
      target === 'placard' || target === 'order'
        ? extractOrderRefFromScan(barcode)
        : null;

    let data: QuickCountBarcodeResult;
    try {
      data = await postBarcode(barcode);
    } catch {
      if (localOrder) {
        foldOrder(localOrder);
      }
      continue;
    }

    if (data.error) {
      if (localOrder) {
        foldOrder(localOrder);
      }
      continue;
    }

    applyBarcodeApiPayload(data);
  }

  if (mergedOrder && (target === 'order' || target === 'placard')) {
    setOrderRef((current) => preferLongerOrderRef(current, mergedOrder!));
    focusQuantity();
    if (target === 'order') {
      matchedTarget = true;
    }
  }

  return matchedTarget;
}
