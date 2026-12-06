import { type Dispatch, type SetStateAction, useCallback } from 'react';

import {
  extractOrderRefFromScan,
  preferLongerOrderRef,
  sanitizeScannedBarcode
} from '@lib/functions/shopFloorBarcode';
import { postQuickCountBarcode } from './UseQuickCountBarcode';
import type { QuickCountPart } from './UseQuickCountStock';
import { quickCountPartFromPayload } from './quickCountApiPayload';

export type QuickCountScanTarget = 'placard' | 'location' | 'order';

export type QuickCountScanRouter = {
  routeBarcodes: (rawBarcodes: string[]) => Promise<void>;
  routeBarcodesForTarget: (
    rawBarcodes: string[],
    target: QuickCountScanTarget
  ) => Promise<boolean>;
};

type RouterDeps = {
  setOrderRef: Dispatch<SetStateAction<string>>;
  applyPartFromApi: (part: QuickCountPart) => void;
  applyLocationPk: (pk: number) => void;
  setScanError: (msg: string | undefined) => void;
  focusQuantity: () => void;
};

export function useQuickCountScanRouter(
  deps: RouterDeps
): QuickCountScanRouter {
  const {
    setOrderRef,
    applyPartFromApi,
    applyLocationPk,
    setScanError,
    focusQuantity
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
        const order = extractOrderRefFromScan(barcode);
        if (order && target !== 'location') {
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

        if (data.part && target === 'placard') {
          const normalized = quickCountPartFromPayload(data.part);
          if (normalized) {
            applyPartFromApi(normalized);
          }
          continue;
        }

        if (
          data.stocklocation?.pk &&
          (target === 'location' || target === 'placard')
        ) {
          applyLocationPk(data.stocklocation.pk);
          if (target === 'location') {
            matchedTarget = true;
          }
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
      focusQuantity,
      setOrderRef,
      setScanError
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
