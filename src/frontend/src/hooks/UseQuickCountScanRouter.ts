import { t } from '@lingui/core/macro';
import { type Dispatch, type SetStateAction, useCallback } from 'react';

import type { ParsedStructuredPlacardQr } from '@lib/functions/shopFloorBarcode';
import type { QuickCountScanTarget } from '../components/quickcount/QuickCountScannerContext';
import {
  type QuickCountScanRouterDeps,
  processQuickCountBarcodes
} from './quickCountScanRouterLogic';

export type { QuickCountScanTarget };

export type QuickCountScanRouter = {
  routeBarcodes: (rawBarcodes: string[]) => Promise<void>;
  routeBarcodesForTarget: (
    rawBarcodes: string[],
    target: QuickCountScanTarget
  ) => Promise<boolean>;
};

type RouterDeps = QuickCountScanRouterDeps & {
  setOrderRef: Dispatch<SetStateAction<string>>;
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
    applyQuantityFromScan,
    hasPart,
    canAutofillQty,
    postBarcode
  } = deps;

  const processBarcodes = useCallback(
    async (rawBarcodes: string[], target: QuickCountScanTarget) => {
      return processQuickCountBarcodes(rawBarcodes, target, {
        setOrderRef,
        applyPartFromApi,
        applyLocationPk,
        setScanError,
        setUnknownPartIpn,
        focusQuantity,
        applyPlacardQrMeta,
        applyQuantityFromScan,
        hasPart,
        canAutofillQty,
        postBarcode,
        formatUnmatchedPartError: (ipn) => t`No part with IPN ${ipn}`
      });
    },
    [
      applyLocationPk,
      applyPartFromApi,
      applyPlacardQrMeta,
      applyQuantityFromScan,
      canAutofillQty,
      focusQuantity,
      hasPart,
      postBarcode,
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

export type { ParsedStructuredPlacardQr };
