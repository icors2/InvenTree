import { type Dispatch, type SetStateAction, useCallback } from 'react';

import {
  extractOrderRefFromScan,
  preferLongerOrderRef,
  sanitizeScannedBarcode
} from '@lib/functions/shopFloorBarcode';
import { postQuickCountBarcode } from './UseQuickCountBarcode';
import type { QuickCountPart } from './UseQuickCountStock';

export type QuickCountScanRouter = {
  routeBarcodes: (rawBarcodes: string[]) => Promise<void>;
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

  const routeBarcodes = useCallback(
    async (rawBarcodes: string[]) => {
      const barcodes = [
        ...new Set(
          rawBarcodes.map(sanitizeScannedBarcode).filter((value) => !!value)
        )
      ];

      if (barcodes.length === 0) {
        return;
      }

      setScanError(undefined);

      let mergedOrder: string | null = null;
      const apiCandidates: string[] = [];

      const foldOrder = (value: string) => {
        mergedOrder = preferLongerOrderRef(mergedOrder ?? undefined, value);
      };

      for (const barcode of barcodes) {
        const order = extractOrderRefFromScan(barcode);
        if (order) {
          foldOrder(order);
        } else {
          apiCandidates.push(barcode);
        }
      }

      for (const barcode of apiCandidates) {
        const data = await postQuickCountBarcode(barcode);

        if (data.error) {
          continue;
        }

        if (data.order_ref) {
          const normalized =
            extractOrderRefFromScan(data.order_ref) ?? data.order_ref;
          foldOrder(normalized);
          continue;
        }

        if (data.part?.pk) {
          applyPartFromApi(data.part);
          continue;
        }

        if (data.stocklocation?.pk) {
          applyLocationPk(data.stocklocation.pk);
        }
      }

      if (mergedOrder) {
        setOrderRef((current) => preferLongerOrderRef(current, mergedOrder!));
        focusQuantity();
      }
    },
    [
      applyLocationPk,
      applyPartFromApi,
      focusQuantity,
      setOrderRef,
      setScanError
    ]
  );

  return { routeBarcodes };
}
