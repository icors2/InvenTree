import { type Dispatch, type SetStateAction, useCallback } from 'react';

import {
  extractOrderRefFromScan,
  parseStructuredPlacardQr,
  preferLongerOrderRef,
  sanitizeScannedBarcode,
  type ParsedStructuredPlacardQr
} from '@lib/functions/shopFloorBarcode';
import { t } from '@lingui/core/macro';
import type { QuickCountScanTarget } from '../components/quickcount/QuickCountScannerContext';
import { postQuickCountBarcode } from './UseQuickCountBarcode';
import { quickCountPartFromPayload } from './quickCountApiPayload';

export type { QuickCountScanTarget };

export type QuickCountScanRouter = {
  routeBarcodes: (rawBarcodes: string[]) => Promise<void>;
  routeBarcodesForTarget: (
    rawBarcodes: string[],
    target: QuickCountScanTarget
  ) => Promise<boolean>;
};

type RouterDeps = {
  setOrderRef: Dispatch<SetStateAction<string>>;
  applyPartFromApi: (part: unknown) => void;
  applyLocationPk: (pk: number) => void;
  setScanError: (msg: string | undefined) => void;
  setUnknownPartIpn: (ipn: string | null) => void;
  focusQuantity: () => void;
  applyPlacardQrMeta?: (meta: ParsedStructuredPlacardQr) => void;
  applyQuantityFromScan?: (qty: number) => void;
};

export function useQuickCountScanRouter(
  deps: RouterDeps
): QuickCountScanRouter {
  const {
    setOrderRef,
    applyPartFromApi,
    applyLocationPk,
    setScanError,
    setUnknownPartIpn,
    focusQuantity,
    applyPlacardQrMeta,
    applyQuantityFromScan
  } = deps;

  const processBarcodes = useCallback(
    async (
      rawBarcodes: string[],
      target: QuickCountScanTarget
    ): Promise<boolean> => {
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

      for (const barcode of barcodes) {
        const placardQr =
          target === 'placard' || target === 'order'
            ? parseStructuredPlacardQr(barcode)
            : undefined;
        if (placardQr) {
          const data = await postQuickCountBarcode(barcode);
          if (data.error) {
            continue;
          }

          if (data.part?.pk && target === 'placard') {
            applyPartFromApi(data.part);
          }
          if (data.order_ref) {
            foldOrder(data.order_ref);
          }
          if (data.qty !== undefined && data.qty > 0 && applyQuantityFromScan) {
            applyQuantityFromScan(data.qty);
          }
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
          continue;
        }

        const order = extractOrderRefFromScan(barcode);
        if (
          order &&
          target !== 'location' &&
          target !== 'part' &&
          target !== 'move_source' &&
          target !== 'move_destination'
        ) {
          foldOrder(order);
        } else if (target !== 'order') {
          apiCandidates.push(barcode);
        }
      }

      for (const barcode of apiCandidates) {
        const data = await postQuickCountBarcode(barcode);

        if (data.error) {
          continue;
        }

        if (data.order_ref && (target === 'order' || target === 'placard')) {
          const normalized =
            extractOrderRefFromScan(data.order_ref) ?? data.order_ref;
          foldOrder(normalized);
          continue;
        }

        if (data.qty !== undefined && data.qty > 0 && applyQuantityFromScan) {
          applyQuantityFromScan(data.qty);
        }

        if (data.part && (target === 'placard' || target === 'part')) {
          const normalized = quickCountPartFromPayload(data.part);
          if (normalized) {
            applyPartFromApi(normalized);
            if (target === 'part') {
              matchedTarget = true;
            }
          }
          continue;
        }

        if (
          data.unmatched_part_ipn &&
          (target === 'placard' || target === 'part')
        ) {
          setUnknownPartIpn(data.unmatched_part_ipn);
          setScanError(t`No part with IPN ${data.unmatched_part_ipn}`);
          if (target === 'part') {
            matchedTarget = true;
          }
          continue;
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
      }

      if (mergedOrder && (target === 'order' || target === 'placard')) {
        setOrderRef((current) => preferLongerOrderRef(current, mergedOrder!));
        focusQuantity();
        if (target === 'order') {
          matchedTarget = true;
        }
      }

      return matchedTarget;
    },
    [
      applyLocationPk,
      applyPartFromApi,
      applyPlacardQrMeta,
      applyQuantityFromScan,
      focusQuantity,
      setOrderRef,
      setScanError,
      setUnknownPartIpn
    ]
  );

  const routeBarcodes = useCallback(
    async (rawBarcodes: string[]) => {
      await processBarcodes(rawBarcodes, 'placard');
    },
    [processBarcodes]
  );

  const routeBarcodesForTarget = useCallback(
    async (rawBarcodes: string[], target: QuickCountScanTarget) => {
      return processBarcodes(rawBarcodes, target);
    },
    [processBarcodes]
  );

  return { routeBarcodes, routeBarcodesForTarget };
}
