import { getDetailUrl } from '@lib/functions/Navigation';
import {
  type ParsedStructuredPlacardQr,
  extractOrderRefFromScan,
  preferLongerOrderRef,
  sanitizeScannedBarcode
} from '@lib/functions/shopFloorBarcode';
import { ApiEndpoints, ModelType, UserRoles, apiUrl } from '@lib/index';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Card,
  Group,
  Space,
  Stack,
  Tabs,
  Text,
  Title
} from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { hideNotification, showNotification } from '@mantine/notifications';
import { IconMinus, IconPackage, IconPlus } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api } from '../../App';
import { Thumbnail } from '../../components/images/Thumbnail';
import PageTitle from '../../components/nav/PageTitle';
import {
  type QuickCountFindHandoff,
  QuickCountFindPanel
} from '../../components/quickcount/QuickCountFindPanel';
import { QuickCountLocationField } from '../../components/quickcount/QuickCountLocationField';
import { QuickCountManualPartField } from '../../components/quickcount/QuickCountManualPartField';
import { QuickCountMoveLocationPanel } from '../../components/quickcount/QuickCountMoveLocationPanel';
import { QuickCountOrderRefField } from '../../components/quickcount/QuickCountOrderRefField';
import { QuickCountPendingPartsAdminHint } from '../../components/quickcount/QuickCountPendingPartsAdminHint';
import { QuickCountQuantityField } from '../../components/quickcount/QuickCountQuantityField';
import {
  type QuickCountScanTarget,
  QuickCountScannerProvider,
  useQuickCountScanner
} from '../../components/quickcount/QuickCountScannerContext';
import { QuickCountSharedScanner } from '../../components/quickcount/QuickCountSharedScanner';
import { QuickCountSnapDebugPanel } from '../../components/quickcount/QuickCountSnapDebugPanel';
import { quickCountPartPrimaryLabel } from '../../components/quickcount/quickCountPartDisplay';
import {
  type PlacardEntryField,
  allPlacardFieldsMissing,
  missingPlacardFields
} from '../../components/quickcount/quickCountPlacardEntry';
import {
  quickCountCanCommit,
  quickCountCanCommitSubtract,
  quickCountValidateForm
} from '../../components/quickcount/quickCountValidateForm';
import { showApiErrorMessage } from '../../functions/notifications';
import type { ReadPlacardResult } from '../../hooks/UseQuickCountReadPlacard';
import { useQuickCountScanRouter } from '../../hooks/UseQuickCountScanRouter';
import {
  type QuickCountPart,
  quickCountAddStock,
  quickCountSubtractStock
} from '../../hooks/UseQuickCountStock';
import { QuickCountInsufficientStockError } from '../../hooks/UseQuickCountStock';
import {
  quickCountPartFromPayload,
  quickCountStockLocationFromPayload
} from '../../hooks/quickCountApiPayload';
import {
  readQuickCountSession,
  sessionSnapshotHasWorkbenchData,
  usePersistQuickCountSession
} from '../../hooks/useQuickCountSessionStorage';
import { useScanBurstBuffer } from '../../hooks/useScanBurstBuffer';
import { useUserState } from '../../states/UserState';

/** Keyboard wedge gap between back-to-back scans (ms). */
const WEDGE_BURST_IDLE_MS = 500;

function QuickCountWorkbench({
  countTabActive,
  findHandoff,
  onFindHandoffApplied
}: Readonly<{
  countTabActive: boolean;
  findHandoff?: QuickCountFindHandoff | null;
  onFindHandoffApplied?: () => void;
}>) {
  const user = useUserState();
  const navigate = useNavigate();
  const { clearTargetScan } = useQuickCountScanner();

  const sessionSeed = useMemo(() => readQuickCountSession(), []);
  const [restoredFromReload, setRestoredFromReload] = useState(() =>
    sessionSeed ? sessionSnapshotHasWorkbenchData(sessionSeed) : false
  );

  const [part, setPart] = useState<QuickCountPart | null>(
    () => sessionSeed?.part ?? null
  );
  const [unknownPartIpn, setUnknownPartIpn] = useState<string | null>(null);
  const [locationPk, setLocationPk] = useLocalStorage<number | null>({
    key: 'quick-count-last-location',
    defaultValue: sessionSeed?.locationPk ?? null
  });
  const [orderRef, setOrderRef] = useState(() => sessionSeed?.orderRef ?? '');
  const [orderRefSource, setOrderRefSource] = useState<
    'barcode' | 'text' | 'qr' | null
  >(null);
  const [orderRefTextHint, setOrderRefTextHint] = useState<string | null>(null);
  const [quantity, setQuantity] = useState<number | ''>(
    () => sessionSeed?.quantity ?? 1
  );
  const [quantityOcrHighlight, setQuantityOcrHighlight] = useState(false);
  const [userEditedOrder, setUserEditedOrder] = useState(false);
  const [userEditedQty, setUserEditedQty] = useState(false);
  const [onlyFillEmptyPlacardFields, setOnlyFillEmptyPlacardFields] =
    useState(false);
  const [placardEntryOpen, setPlacardEntryOpen] = useState(false);
  const [missingPlacardFieldHints, setMissingPlacardFieldHints] = useState<
    Set<PlacardEntryField>
  >(() => new Set());
  const [partFieldScanError, setPartFieldScanError] = useState<
    string | undefined
  >();
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | undefined>();
  const [committing, setCommitting] = useState(false);
  const [placardClearKey, setPlacardClearKey] = useState(0);
  const [locationFieldKey, setLocationFieldKey] = useState(() =>
    sessionSeed?.locationPk ? 1 : 0
  );
  const [partFieldKey, setPartFieldKey] = useState(() =>
    sessionSeed?.part ? 1 : 0
  );
  const [locationName, setLocationName] = useState('');
  const [locationScanError, setLocationScanError] = useState<
    string | undefined
  >();
  const [systemQtyHint, setSystemQtyHint] = useState<number | null>(null);
  const [placardQrContext, setPlacardQrContext] = useState<
    ParsedStructuredPlacardQr | undefined
  >();

  const orderRefInputRef = useRef<HTMLInputElement>(null);
  const quantityInputRef = useRef<HTMLInputElement>(null);

  usePersistQuickCountSession({
    part,
    locationPk,
    orderRef,
    quantity
  });

  const hasQty = typeof quantity === 'number' && quantity > 0;
  const hasOrder = Boolean(orderRef.trim());
  const hasLocation = Boolean(locationPk);

  const focusQuantity = useCallback(() => {
    window.setTimeout(() => quantityInputRef.current?.focus(), 50);
  }, []);

  const clearPlacardFieldHint = useCallback((field: PlacardEntryField) => {
    setMissingPlacardFieldHints((current) => {
      if (!current.has(field)) {
        return current;
      }
      const next = new Set(current);
      next.delete(field);
      return next;
    });
  }, []);

  const openPlacardEntryForMissing = useCallback(
    (fields: PlacardEntryField[]) => {
      if (fields.length === 0) {
        return;
      }
      setPlacardEntryOpen(true);
      setMissingPlacardFieldHints(new Set(fields));
    },
    []
  );

  const showPlacardMissingHint = useCallback(
    (field: PlacardEntryField) =>
      placardEntryOpen && missingPlacardFieldHints.has(field),
    [missingPlacardFieldHints, placardEntryOpen]
  );

  const applyQuantityFromOcr = useCallback(
    (qty: number) => {
      clearPlacardFieldHint('qty');
      setQuantity(qty);
      setQuantityOcrHighlight(true);
      clearTargetScan();
      focusQuantity();
    },
    [clearPlacardFieldHint, clearTargetScan, focusQuantity]
  );

  const applyQuantityFromScan = useCallback(
    (qty: number) => {
      applyQuantityFromOcr(qty);
    },
    [applyQuantityFromOcr]
  );

  const applyPlacardQrMeta = useCallback((meta: ParsedStructuredPlacardQr) => {
    setPlacardQrContext(meta);
  }, []);

  const applyPartFromApi = useCallback(
    async (partPayload: unknown) => {
      let normalized = quickCountPartFromPayload(partPayload);
      if (!normalized) {
        return;
      }

      if (!normalized.name?.trim() || !normalized.IPN?.trim()) {
        try {
          const rsp = await api.get(
            apiUrl(ApiEndpoints.part_list, normalized.pk)
          );
          normalized = quickCountPartFromPayload(rsp.data) ?? normalized;
        } catch {
          // keep partial payload
        }
      }

      setPart(normalized);
      setUnknownPartIpn(null);
      setScanError(undefined);
      setPlacardEntryOpen(true);
      clearPlacardFieldHint('part');
    },
    [clearPlacardFieldHint]
  );

  const applyLocationPk = useCallback(
    (pk: number, name?: string) => {
      clearPlacardFieldHint('location');
      setLocationPk(pk);
      setLocationFieldKey((key) => key + 1);
      setLocationScanError(undefined);
      if (name) {
        setLocationName(name);
      }
      window.setTimeout(() => orderRefInputRef.current?.focus(), 50);
    },
    [clearPlacardFieldHint, setLocationPk]
  );

  useEffect(() => {
    if (!findHandoff) {
      return;
    }
    setPart(findHandoff.part);
    setUnknownPartIpn(null);
    applyLocationPk(
      findHandoff.locationPk,
      findHandoff.locationName || findHandoff.locationPath
    );
    const normalizedOrder = findHandoff.orderRef.trim();
    setOrderRef(normalizedOrder);
    setOrderRefSource(normalizedOrder ? 'barcode' : null);
    setOrderRefTextHint(null);
    setQuantity('');
    setUserEditedQty(true);
    setUserEditedOrder(Boolean(normalizedOrder));
    setSystemQtyHint(findHandoff.systemQuantity);
    setScanError(undefined);
    onFindHandoffApplied?.();
  }, [findHandoff, onFindHandoffApplied, applyLocationPk]);

  useEffect(() => {
    if (!locationPk) {
      setLocationName('');
      return;
    }
    void (async () => {
      try {
        const rsp = await api.get(
          apiUrl(ApiEndpoints.stock_location_list, locationPk)
        );
        const name = rsp.data?.name;
        if (typeof name === 'string') {
          setLocationName(name);
        }
      } catch {
        // label optional for toast
      }
    })();
  }, [locationPk]);

  const applyOrderRef = useCallback(
    (value: string) => {
      const normalized =
        extractOrderRefFromScan(value) ??
        preferLongerOrderRef(undefined, value);
      clearPlacardFieldHint('order');
      setOrderRef((current) => preferLongerOrderRef(current, normalized));
      focusQuantity();
    },
    [clearPlacardFieldHint, focusQuantity]
  );

  const { routeBarcodes } = useQuickCountScanRouter({
    setOrderRef,
    applyPartFromApi,
    applyLocationPk,
    setScanError,
    setUnknownPartIpn,
    focusQuantity,
    applyPlacardQrMeta,
    applyQuantityFromScan,
    hasPart: () => Boolean(part),
    canAutofillQty: () => !userEditedQty && quantity === 1
  });

  const runRouteBatch = useCallback(
    async (rawBarcodes: string[]) => {
      setScanning(true);
      setScanError(undefined);
      try {
        await routeBarcodes(rawBarcodes);
      } catch (error) {
        showApiErrorMessage({
          error,
          title: t`Scan Error`,
          message: t`Failed to scan barcode`
        });
      } finally {
        setScanning(false);
      }
    },
    [routeBarcodes]
  );

  const queueWedgeScan = useScanBurstBuffer(runRouteBatch, WEDGE_BURST_IDLE_MS);

  const handleWedgeScan = useCallback(
    (raw: string) => {
      const barcode = sanitizeScannedBarcode(raw);
      if (!barcode) {
        return;
      }
      queueWedgeScan(barcode);
    },
    [queueWedgeScan]
  );

  const applyReadPlacardResult = useCallback(
    (
      result: ReadPlacardResult,
      target: QuickCountScanTarget,
      options?: { onlyFillEmpty?: boolean }
    ) => {
      if (result.error) {
        setScanError(String(result.error));
      }

      const onlyFillEmpty = Boolean(options?.onlyFillEmpty);
      const fillPart = target === 'placard';
      const fillLocation = target === 'placard' || target === 'location';
      const fillOrder = target === 'placard' || target === 'order';
      const fillQty = target === 'placard' || target === 'qty';

      if (fillPart && result.unmatched_part_ipn && (!onlyFillEmpty || !part)) {
        setPart(null);
        setUnknownPartIpn(result.unmatched_part_ipn);
        setScanError(t`No part with IPN ${result.unmatched_part_ipn}`);
      } else if (fillPart && result.part && (!onlyFillEmpty || !part)) {
        void applyPartFromApi(result.part);
      }

      const resolvedLocation = quickCountStockLocationFromPayload(
        result.stocklocation
      );
      if (fillLocation && resolvedLocation && (!onlyFillEmpty || !locationPk)) {
        applyLocationPk(resolvedLocation.pk, resolvedLocation.name);
      }

      if (fillOrder) {
        if (
          result.order_ref &&
          (!onlyFillEmpty || (!orderRef.trim() && !userEditedOrder))
        ) {
          applyOrderRef(result.order_ref);
          setOrderRefSource(result.order_ref_source ?? 'barcode');
          setOrderRefTextHint(null);
        } else if (
          result.order_ref_text_hint &&
          (!onlyFillEmpty || (!orderRef.trim() && !userEditedOrder))
        ) {
          setOrderRefSource(null);
          setOrderRefTextHint(result.order_ref_text_hint);
        } else if (!onlyFillEmpty) {
          setOrderRefSource(null);
          setOrderRefTextHint(null);
        }
      }
      if (
        fillQty &&
        result.qty !== undefined &&
        result.qty > 0 &&
        (!onlyFillEmpty || (!userEditedQty && quantity === 1))
      ) {
        applyQuantityFromOcr(result.qty);
      }

      if (result.placard_qr && result.qr) {
        setPlacardQrContext({
          pn: result.part?.IPN ?? '',
          mo: result.order_ref,
          qty: result.qty,
          of: result.qr.of,
          op: result.qr.op,
          due: result.qr.due,
          v: result.qr.v
        });
      } else if (!result.placard_qr) {
        setPlacardQrContext(undefined);
      }

      if (target === 'placard') {
        const partAfter =
          (fillPart && result.part && (!onlyFillEmpty || !part)) ||
          (fillPart &&
            result.unmatched_part_ipn &&
            (!onlyFillEmpty || !part)) ||
          Boolean(part || unknownPartIpn);
        const locationAfter =
          (fillLocation &&
            resolvedLocation &&
            (!onlyFillEmpty || !locationPk)) ||
          Boolean(locationPk);
        const orderAfterRead =
          fillOrder &&
          Boolean(
            (result.order_ref &&
              (!onlyFillEmpty || (!orderRef.trim() && !userEditedOrder))) ||
              (result.order_ref_text_hint &&
                (!onlyFillEmpty || (!orderRef.trim() && !userEditedOrder)))
          );
        const orderAfter =
          orderAfterRead || Boolean(orderRef.trim()) || userEditedOrder;
        const qtyFromPlacard =
          fillQty && result.qty !== undefined && result.qty > 0;
        const qtyAfter =
          (qtyFromPlacard &&
            (!onlyFillEmpty || (!userEditedQty && quantity === 1))) ||
          userEditedQty ||
          (typeof quantity === 'number' && quantity > 0 && quantity !== 1);

        const missing = missingPlacardFields({
          hasPart: partAfter,
          hasLocation: locationAfter,
          hasOrder: orderAfter,
          hasQty: qtyAfter
        });
        openPlacardEntryForMissing(missing);
      }

      setOnlyFillEmptyPlacardFields(false);
    },
    [
      applyLocationPk,
      applyOrderRef,
      applyPartFromApi,
      applyQuantityFromOcr,
      locationPk,
      orderRef,
      part,
      quantity,
      userEditedOrder,
      userEditedQty,
      openPlacardEntryForMissing,
      unknownPartIpn
    ]
  );

  const prepareForNextPlacard = useCallback(() => {
    setPart(null);
    setUnknownPartIpn(null);
    setOrderRef('');
    setOrderRefSource(null);
    setOrderRefTextHint(null);
    setQuantity(1);
    setQuantityOcrHighlight(false);
    setUserEditedOrder(false);
    setUserEditedQty(false);
    setOnlyFillEmptyPlacardFields(false);
    setPlacardEntryOpen(false);
    setMissingPlacardFieldHints(new Set());
    setPartFieldScanError(undefined);
    setPlacardQrContext(undefined);
    setScanError(undefined);
    setSystemQtyHint(null);
    setPlacardClearKey((key) => key + 1);
    setPartFieldKey((key) => key + 1);
  }, []);

  const placardQrSummary = useMemo(() => {
    if (!placardQrContext) {
      return undefined;
    }
    const bits: string[] = [];
    if (placardQrContext.of) {
      bits.push(t`OF: ${placardQrContext.of}`);
    }
    if (placardQrContext.op) {
      bits.push(t`OP: ${placardQrContext.op}`);
    }
    if (placardQrContext.due) {
      bits.push(t`Due: ${placardQrContext.due}`);
    }
    return bits.length > 0 ? bits.join(' · ') : undefined;
  }, [placardQrContext]);

  const formSnapshot = useMemo(
    () => ({
      partPk: part?.pk ?? null,
      unknownPartIpn,
      locationPk,
      quantity
    }),
    [locationPk, part?.pk, quantity, unknownPartIpn]
  );

  const validateForm = useCallback(
    (mode: 'add' | 'subtract'): string | null =>
      quickCountValidateForm(formSnapshot, mode, {
        selectPart: t`Select or enter a part first`,
        subtractNeedsPart: t`Subtract needs an existing part in the database`,
        selectLocation: t`Scan or select a stock location`,
        positiveQuantity: t`Enter a positive quantity`
      }),
    [formSnapshot]
  );

  const canCommit = quickCountCanCommit(formSnapshot);
  const canCommitSubtract = quickCountCanCommitSubtract(formSnapshot);

  const commit = useCallback(
    async (mode: 'add' | 'subtract') => {
      const validation = validateForm(mode);
      if (validation) {
        showNotification({
          color: 'orange',
          title: t`Incomplete`,
          message: validation
        });
        return;
      }

      if (
        mode === 'add' &&
        !user.hasAddRole(UserRoles.stock) &&
        !user.hasChangeRole(UserRoles.stock)
      ) {
        showNotification({
          color: 'red',
          title: t`Permission denied`,
          message: t`You do not have permission to add stock`
        });
        return;
      }

      if (mode === 'subtract' && !user.hasChangeRole(UserRoles.stock)) {
        showNotification({
          color: 'red',
          title: t`Permission denied`,
          message: t`You do not have permission to remove stock`
        });
        return;
      }

      setCommitting(true);
      hideNotification('quick-count-success');

      const usePendingAdd = mode === 'add' && !part && Boolean(unknownPartIpn);
      const committedPart = part;
      const committedQty = Number(quantity);
      const committedLocationLabel = locationName || String(locationPk ?? '');
      const committedOrderRef = (
        orderRefInputRef.current?.value ??
        orderRef ??
        ''
      ).trim();

      try {
        const payload = usePendingAdd
          ? {
              locationPk: locationPk!,
              orderRef: committedOrderRef,
              quantity: committedQty,
              createPendingPart: true,
              pendingPartIpn: unknownPartIpn!,
              source: 'web_quick_count'
            }
          : {
              partPk: committedPart!.pk,
              locationPk: locationPk!,
              orderRef: committedOrderRef,
              quantity: committedQty
            };

        const partLabel = usePendingAdd
          ? unknownPartIpn!
          : committedPart!.IPN || committedPart!.name;
        const toastLine =
          mode === 'add'
            ? t`+${committedQty} ${partLabel} at ${committedLocationLabel}`
            : t`−${committedQty} ${partLabel} at ${committedLocationLabel}`;

        if (mode === 'add') {
          const outcome = await quickCountAddStock(payload);
          if (outcome.pending && outcome.part) {
            await applyPartFromApi(outcome.part);
          }
          if (outcome.pending) {
            showNotification({
              id: 'quick-count-pending',
              color: 'blue',
              title: t`Flagged for review`,
              message: t`Stock was added under a placeholder part. An administrator can review pending parts in the parts list.`,
              autoClose: 8000
            });
          }
        } else {
          const outcome = await quickCountSubtractStock({
            partPk: committedPart!.pk,
            locationPk: locationPk!,
            orderRef: committedOrderRef,
            quantity: committedQty
          });
          if (outcome.orderFallback && committedOrderRef) {
            showNotification({
              id: 'quick-count-mo-fallback',
              color: 'orange',
              title: t`MO/SO fallback`,
              message: t`No (or not enough) stock for that MO/SO; quantity was taken from other items at this location (Kanban / mixed bin).`,
              autoClose: 6000
            });
          }
        }

        showNotification({
          id: 'quick-count-success',
          color: 'green',
          title: mode === 'add' ? t`Stock added` : t`Stock removed`,
          message: toastLine,
          autoClose: 4000
        });

        prepareForNextPlacard();
      } catch (error: any) {
        if (error instanceof QuickCountInsufficientStockError) {
          showNotification({
            color: 'red',
            title: t`Not enough stock`,
            message: t`Requested ${error.requested}, but only ${error.available} available at this location for this part.`
          });
        } else if (error?.message === 'no_matching_stock') {
          showNotification({
            color: 'red',
            title: t`No matching stock`,
            message: t`No stock item at this location for this part and MO/SO`
          });
        } else {
          showApiErrorMessage({
            error,
            title: t`Error`,
            message: t`Stock update failed`
          });
        }
      } finally {
        setCommitting(false);
      }
    },
    [
      applyPartFromApi,
      locationPk,
      locationName,
      orderRef,
      part,
      quantity,
      unknownPartIpn,
      prepareForNextPlacard,
      user,
      validateForm
    ]
  );

  const commitPendingAnyway = useCallback(() => {
    void commit('add');
  }, [commit]);

  const canAdjustStock = user.hasChangeRole(UserRoles.stock);
  const canCreateStock =
    user.hasAddRole(UserRoles.stock) || user.hasChangeRole(UserRoles.stock);

  const partFieldDisplay = part?.IPN ?? unknownPartIpn ?? '';
  const handlePartFieldTyping = useCallback(() => {
    clearPlacardFieldHint('part');
    setPartFieldScanError(undefined);
    setPart(null);
    setUnknownPartIpn(null);
    setPlacardEntryOpen(true);
  }, [clearPlacardFieldHint]);

  const handlePartFieldResolved = useCallback(
    (partPayload: unknown) => {
      clearPlacardFieldHint('part');
      setPlacardEntryOpen(true);
      void applyPartFromApi(partPayload);
    },
    [applyPartFromApi, clearPlacardFieldHint]
  );

  const handleUnknownPartFromField = useCallback(
    (ipn: string) => {
      clearPlacardFieldHint('part');
      setPlacardEntryOpen(true);
      setPart(null);
      setUnknownPartIpn(ipn);
      setScanError(t`No part with IPN ${ipn}`);
    },
    [clearPlacardFieldHint]
  );

  const handlePlacardCaptureFailed = useCallback(() => {
    openPlacardEntryForMissing(allPlacardFieldsMissing());
  }, [openPlacardEntryForMissing]);

  return (
    <Stack gap='md' maw={640}>
      <Text c='dimmed' size='sm'>
        <Trans>
          For initial counts without placards, search for a part and location
          below, then Add or Subtract. Scanning, placard photos, and MO/SO are
          optional. Location is remembered between parts.
        </Trans>
      </Text>

      {restoredFromReload && (
        <Alert
          color='blue'
          variant='light'
          title={t`Restored after reload`}
          withCloseButton
          onClose={() => setRestoredFromReload(false)}
        >
          <Trans>
            Safari reloaded this tab; your in-progress Quick Count fields were
            restored from this session.
          </Trans>
        </Alert>
      )}

      <QuickCountSnapDebugPanel />

      {unknownPartIpn && !part && (
        <Alert color='orange' title={t`No part with IPN ${unknownPartIpn}`}>
          <Stack gap='sm'>
            <Text size='sm'>
              <Trans>
                The barcode was read successfully, but no part uses this IPN in
                InvenTree.
              </Trans>
            </Text>
            <Text size='sm' c='dimmed'>
              <Trans>
                Subtract is not available until a real part exists with stock at
                this location.
              </Trans>
            </Text>
            <Button
              type='button'
              color='orange'
              disabled={!canCreateStock || !canCommit || committing}
              loading={committing}
              onClick={commitPendingAnyway}
            >
              <Trans>Count anyway and flag for admin</Trans>
            </Button>
          </Stack>
        </Alert>
      )}

      <QuickCountSharedScanner
        countTabActive={countTabActive}
        processing={scanning}
        scanError={scanError && !unknownPartIpn ? scanError : undefined}
        placardClearKey={placardClearKey}
        hasPart={Boolean(part)}
        hasLocation={hasLocation}
        hasOrder={hasOrder}
        hasQty={hasQty}
        onlyFillEmptyPlacardFields={onlyFillEmptyPlacardFields}
        onPlacardRetakeRequested={() => setOnlyFillEmptyPlacardFields(true)}
        onPlacardCaptureFailed={handlePlacardCaptureFailed}
        partFieldValue={partFieldDisplay}
        showPartMissingFromPlacard={showPlacardMissingHint('part')}
        onPartFieldTyping={handlePartFieldTyping}
        onPartFieldResolved={handlePartFieldResolved}
        onUnknownPartIpn={handleUnknownPartFromField}
        onPartFieldScanError={setPartFieldScanError}
        onPlacardResult={applyReadPlacardResult}
        onWedgeScan={handleWedgeScan}
      />
      {partFieldScanError && (
        <Alert color='red' title={t`Part`} p='xs'>
          {partFieldScanError}
        </Alert>
      )}

      <Card withBorder p='md'>
        <Stack gap='md'>
          <QuickCountManualPartField
            partPk={part?.pk ?? null}
            partFieldKey={partFieldKey}
            unknownPartIpn={unknownPartIpn}
            showMissingFromPlacard={showPlacardMissingHint('part')}
            onPartTyping={handlePartFieldTyping}
            onPartResolved={handlePartFieldResolved}
            onUnknownPartIpn={handleUnknownPartFromField}
            onScanError={setPartFieldScanError}
          />
          <QuickCountLocationField
            locationPk={locationPk}
            locationFieldKey={locationFieldKey}
            onLocationResolved={(pk) => applyLocationPk(pk)}
            onLocationScanError={setLocationScanError}
            showMissingFromPlacard={showPlacardMissingHint('location')}
            onLocationTyping={() => clearPlacardFieldHint('location')}
          />
          {locationScanError && (
            <Alert color='red' title={t`Location`}>
              {locationScanError}
            </Alert>
          )}
        </Stack>
      </Card>

      {canCommit && !hasOrder && Boolean(part || unknownPartIpn) && (
        <Alert color='orange' variant='light' title={t`MO/SO optional`}>
          <Trans>
            No manufacturing or sales order is set. Subtract may not find stock
            without a matching order reference on the item.
          </Trans>
        </Alert>
      )}

      <Card withBorder p='md'>
        <Stack gap='md'>
          {part ? (
            <Group wrap='nowrap' align='flex-start'>
              <Thumbnail
                src={part.thumbnail ?? undefined}
                alt={part.name || part.IPN || 'Part'}
                size={48}
              />
              <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                <Text size='sm' fw={600} lineClamp={2}>
                  {quickCountPartPrimaryLabel(part.IPN, part.name) ||
                    t`Part #${part.pk}`}
                </Text>
                {part.description?.trim() ? (
                  <Text size='sm' c='dimmed' lineClamp={3}>
                    {part.description}
                  </Text>
                ) : null}
                <Button
                  type='button'
                  variant='subtle'
                  size='compact-xs'
                  leftSection={<IconPackage size={14} />}
                  onClick={() =>
                    navigate(getDetailUrl(ModelType.part, part.pk))
                  }
                >
                  <Trans>View part</Trans>
                </Button>
              </Stack>
            </Group>
          ) : unknownPartIpn ? (
            <Text size='sm' fw={600}>
              {unknownPartIpn}
            </Text>
          ) : (
            <Text size='sm' c='dimmed'>
              <Trans>
                Select a part above to add stock, or use Subtract after you pick
                an existing part from search.
              </Trans>
            </Text>
          )}

          <QuickCountOrderRefField
            orderRef={orderRef}
            orderRefSource={orderRefSource}
            orderRefTextHint={orderRefTextHint}
            showMissingFromPlacard={showPlacardMissingHint('order')}
            onOrderRefChange={(value) => {
              clearPlacardFieldHint('order');
              setUserEditedOrder(true);
              setOrderRefSource(null);
              setOrderRefTextHint(null);
              setOrderRef(value);
            }}
            onOrderResolved={(value) => {
              setOrderRefSource('barcode');
              setOrderRefTextHint(null);
              applyOrderRef(value);
            }}
            orderInputRef={orderRefInputRef}
          />

          {systemQtyHint != null && (
            <Text size='sm' c='dimmed'>
              <Trans>
                System quantity at this bin: {systemQtyHint} (enter your
                physical count below).
              </Trans>
            </Text>
          )}

          <QuickCountQuantityField
            quantity={quantity}
            quantityInputRef={quantityInputRef}
            quantityOcrHighlight={quantityOcrHighlight}
            showMissingFromPlacard={showPlacardMissingHint('qty')}
            onQuantityChange={(value) => {
              clearPlacardFieldHint('qty');
              setQuantityOcrHighlight(false);
              setUserEditedQty(true);
              setQuantity(value);
            }}
          />

          {placardQrSummary && (
            <Text size='xs' c='dimmed'>
              {placardQrSummary}
            </Text>
          )}

          <Group grow>
            <Button
              type='button'
              color='green'
              leftSection={<IconPlus size={18} />}
              loading={committing}
              disabled={!canCreateStock || !canCommit}
              onClick={(event) => {
                event.preventDefault();
                void commit('add');
              }}
            >
              <Trans>Add</Trans>
            </Button>
            <Button
              type='button'
              color='red'
              leftSection={<IconMinus size={18} />}
              loading={committing}
              disabled={!canAdjustStock || !canCommitSubtract}
              onClick={(event) => {
                event.preventDefault();
                void commit('subtract');
              }}
            >
              <Trans>Subtract</Trans>
            </Button>
          </Group>
        </Stack>
      </Card>

      <QuickCountPendingPartsAdminHint />
    </Stack>
  );
}

export default function QuickCount() {
  const user = useUserState();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const initialTab =
    tabParam === 'find' ? 'find' : tabParam === 'move' ? 'move' : 'count';
  const [activeTab, setActiveTab] = useState<'count' | 'find' | 'move'>(
    initialTab
  );
  const [findHandoff, setFindHandoff] = useState<QuickCountFindHandoff | null>(
    null
  );
  const [scanTarget, setScanTarget] = useState<QuickCountScanTarget>(() =>
    initialTab === 'move' ? 'move_source' : 'placard'
  );
  const [cameraAvailable, setCameraAvailable] = useState(true);
  const canUsePage = useMemo(
    () =>
      user.hasViewPermission(ModelType.part) &&
      user.hasViewPermission(ModelType.stocklocation) &&
      user.hasViewPermission(ModelType.stockitem),
    [user]
  );

  if (!canUsePage) {
    return (
      <>
        <PageTitle title={t`Quick Count`} />
        <Title order={1}>
          <Trans>Quick Count</Trans>
        </Title>
        <Space h='md' />
        <Alert color='red' title={t`Permission denied`}>
          <Trans>
            Quick Count needs view access to parts, stock locations, and stock
            items.
          </Trans>
        </Alert>
      </>
    );
  }

  return (
    <>
      <PageTitle title={t`Quick Count`} />
      <Title order={1}>
        <Trans>Quick Count</Trans>
      </Title>
      <Space h='md' />
      <QuickCountScannerProvider
        scanTarget={scanTarget}
        setScanTarget={setScanTarget}
        cameraAvailable={cameraAvailable}
        setCameraAvailable={setCameraAvailable}
      >
        <Tabs
          value={activeTab}
          onChange={(value) => {
            const next = (value ?? 'count') as 'count' | 'find' | 'move';
            setActiveTab(next);
            if (next === 'find') {
              setSearchParams({ tab: 'find' }, { replace: true });
            } else if (next === 'move') {
              setSearchParams({ tab: 'move' }, { replace: true });
              setScanTarget('move_source');
            } else {
              setScanTarget('placard');
              setSearchParams({}, { replace: true });
            }
          }}
        >
          <Tabs.List mb='md'>
            <Tabs.Tab value='count'>
              <Trans>Count</Trans>
            </Tabs.Tab>
            <Tabs.Tab value='find'>
              <Trans>Find</Trans>
            </Tabs.Tab>
            <Tabs.Tab value='move'>
              <Trans>Move Location</Trans>
            </Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value='count' keepMounted={false}>
            <QuickCountWorkbench
              countTabActive={activeTab === 'count'}
              findHandoff={findHandoff}
              onFindHandoffApplied={() => setFindHandoff(null)}
            />
          </Tabs.Panel>
          <Tabs.Panel value='find' keepMounted={false}>
            <QuickCountFindPanel
              onSelectRow={(handoff) => {
                setFindHandoff(handoff);
                setActiveTab('count');
                setScanTarget('placard');
                setSearchParams({}, { replace: true });
              }}
            />
          </Tabs.Panel>
          <Tabs.Panel value='move' keepMounted={false}>
            <QuickCountMoveLocationPanel />
          </Tabs.Panel>
        </Tabs>
      </QuickCountScannerProvider>
    </>
  );
}
