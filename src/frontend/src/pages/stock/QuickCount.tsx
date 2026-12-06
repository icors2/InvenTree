import { getDetailUrl } from '@lib/functions/Navigation';
import {
  extractOrderRefFromScan,
  preferLongerOrderRef,
  sanitizeScannedBarcode
} from '@lib/functions/shopFloorBarcode';
import { ModelType, UserRoles } from '@lib/index';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Alert, Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { hideNotification, showNotification } from '@mantine/notifications';
import { IconMinus, IconPackage, IconPlus } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Thumbnail } from '../../components/images/Thumbnail';
import PageTitle from '../../components/nav/PageTitle';
import { QuickCountLocationField } from '../../components/quickcount/QuickCountLocationField';
import { QuickCountOrderRefField } from '../../components/quickcount/QuickCountOrderRefField';
import { QuickCountQuantityField } from '../../components/quickcount/QuickCountQuantityField';
import {
  type QuickCountScanTarget,
  QuickCountScannerProvider,
  useQuickCountScanner
} from '../../components/quickcount/QuickCountScannerContext';
import { QuickCountSharedScanner } from '../../components/quickcount/QuickCountSharedScanner';
import { showApiErrorMessage } from '../../functions/notifications';
import { useQuickCountPlacardOcr } from '../../hooks/UseQuickCountPlacardOcr';
import { useQuickCountScanRouter } from '../../hooks/UseQuickCountScanRouter';
import {
  type QuickCountPart,
  quickCountAddStock,
  quickCountSubtractStock
} from '../../hooks/UseQuickCountStock';
import { useScanBurstBuffer } from '../../hooks/useScanBurstBuffer';
import { useUserState } from '../../states/UserState';

/** Keyboard wedge gap between back-to-back scans (ms). */
const WEDGE_BURST_IDLE_MS = 500;

function QuickCountWorkbench({
  onRegisterQtyPhotoFallback
}: Readonly<{
  onRegisterQtyPhotoFallback: (open: () => void) => void;
}>) {
  const user = useUserState();
  const navigate = useNavigate();
  const { clearTargetScan } = useQuickCountScanner();

  const [part, setPart] = useState<QuickCountPart | null>(null);
  const [locationPk, setLocationPk] = useLocalStorage<number | null>({
    key: 'quick-count-last-location',
    defaultValue: null
  });
  const [orderRef, setOrderRef] = useState('');
  const [quantity, setQuantity] = useState<number | ''>(1);
  const [quantityOcrHighlight, setQuantityOcrHighlight] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | undefined>();
  const [committing, setCommitting] = useState(false);
  const [scanResetKey, setScanResetKey] = useState(0);
  const [locationFieldKey, setLocationFieldKey] = useState(0);
  const [locationScanError, setLocationScanError] = useState<
    string | undefined
  >();

  const orderRefInputRef = useRef<HTMLInputElement>(null);
  const quantityInputRef = useRef<HTMLInputElement>(null);
  const qtyFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onRegisterQtyPhotoFallback(() => {
      qtyFileRef.current?.click();
    });
  }, [onRegisterQtyPhotoFallback]);

  const hasQty = typeof quantity === 'number' && quantity > 0;
  const hasOrder = Boolean(orderRef.trim());
  const hasLocation = Boolean(locationPk);

  const focusQuantity = useCallback(() => {
    window.setTimeout(() => quantityInputRef.current?.focus(), 50);
  }, []);

  const applyQuantityFromOcr = useCallback(
    (qty: number) => {
      setQuantity(qty);
      setQuantityOcrHighlight(true);
      clearTargetScan();
      focusQuantity();
    },
    [clearTargetScan, focusQuantity]
  );

  const { runOcrOnImage } = useQuickCountPlacardOcr(applyQuantityFromOcr);

  const applyPartFromApi = useCallback((partPayload: QuickCountPart) => {
    setPart({
      pk: partPayload.pk,
      name: partPayload.name,
      IPN: partPayload.IPN,
      thumbnail: partPayload.thumbnail
    });
    setScanError(undefined);
  }, []);

  const applyLocationPk = useCallback(
    (pk: number) => {
      setLocationPk(pk);
      setLocationFieldKey((key) => key + 1);
      setLocationScanError(undefined);
      window.setTimeout(() => orderRefInputRef.current?.focus(), 50);
    },
    [setLocationPk]
  );

  const applyOrderRef = useCallback(
    (value: string) => {
      const normalized =
        extractOrderRefFromScan(value) ??
        preferLongerOrderRef(undefined, value);
      setOrderRef((current) => preferLongerOrderRef(current, normalized));
      focusQuantity();
    },
    [focusQuantity]
  );

  const { routeBarcodes, routeBarcodesForTarget } = useQuickCountScanRouter({
    setOrderRef,
    applyPartFromApi,
    applyLocationPk,
    setScanError,
    focusQuantity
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

  const handleTargetBarcodes = useCallback(
    async (rawBarcodes: string[], target: QuickCountScanTarget) => {
      if (target === 'qty') {
        return false;
      }
      setScanning(true);
      try {
        return await routeBarcodesForTarget(
          rawBarcodes,
          target === 'order' ? 'order' : 'location'
        );
      } finally {
        setScanning(false);
      }
    },
    [routeBarcodesForTarget]
  );

  const resetForNextPart = useCallback(() => {
    setPart(null);
    setOrderRef('');
    setQuantity(1);
    setQuantityOcrHighlight(false);
    setScanError(undefined);
    setScanResetKey((key) => key + 1);
  }, []);

  const validateForm = useCallback((): string | null => {
    if (!part) return t`Scan a part first`;
    if (!locationPk) return t`Scan or select a stock location`;
    if (!orderRef.trim()) return t`Enter or scan an MO/SO number`;
    if (!quantity || quantity <= 0) return t`Enter a positive quantity`;
    return null;
  }, [locationPk, orderRef, part, quantity]);

  const commit = useCallback(
    async (mode: 'add' | 'subtract') => {
      const validation = validateForm();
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

      try {
        const payload = {
          partPk: part!.pk,
          locationPk: locationPk!,
          orderRef: orderRef.trim(),
          quantity: Number(quantity)
        };

        if (mode === 'add') {
          const outcome = await quickCountAddStock(payload);
          showNotification({
            id: 'quick-count-success',
            color: 'green',
            title: t`Stock added`,
            message:
              outcome === 'added'
                ? t`Quantity added to matching stock at this location`
                : t`New stock item created`
          });
        } else {
          await quickCountSubtractStock(payload);
          showNotification({
            id: 'quick-count-success',
            color: 'green',
            title: t`Stock removed`,
            message: t`Quantity removed from matching stock at this location`
          });
        }

        resetForNextPart();
      } catch (error: any) {
        if (error?.message === 'no_matching_stock') {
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
    [locationPk, orderRef, part, quantity, resetForNextPart, user, validateForm]
  );

  const canAdjustStock = user.hasChangeRole(UserRoles.stock);
  const canCreateStock =
    user.hasAddRole(UserRoles.stock) || user.hasChangeRole(UserRoles.stock);

  return (
    <Stack gap='md' maw={640}>
      <Text c='dimmed' size='sm'>
        <Trans>
          Use the camera at the top for placards and field scan buttons.
          Location is remembered between parts.
        </Trans>
      </Text>

      <input
        ref={qtyFileRef}
        type='file'
        accept='image/jpeg,image/png,image/*'
        capture='environment'
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) {
            void runOcrOnImage(file);
          }
          event.currentTarget.value = '';
        }}
      />

      <QuickCountSharedScanner
        processing={scanning}
        scanError={scanError}
        scanResetKey={scanResetKey}
        hasPart={Boolean(part)}
        hasLocation={hasLocation}
        hasOrder={hasOrder}
        hasQty={hasQty}
        placardCaptureActive
        onBarcodes={(codes) => {
          void runRouteBatch(codes);
        }}
        onTargetBarcodes={handleTargetBarcodes}
        onOcrFrame={runOcrOnImage}
        onWedgeScan={handleWedgeScan}
      />

      {part && (
        <Card withBorder p='md'>
          <Stack gap='md'>
            <Group wrap='nowrap'>
              <Thumbnail
                src={part.thumbnail ?? undefined}
                alt={part.name}
                size={48}
              />
              <Stack gap={2}>
                <Title order={4}>{part.name}</Title>
                <Text size='sm' c='dimmed'>
                  {part.IPN ?? ''}
                </Text>
                <Button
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

            <QuickCountLocationField
              locationPk={locationPk}
              locationFieldKey={locationFieldKey}
              onLocationResolved={applyLocationPk}
              onLocationScanError={setLocationScanError}
            />
            {locationScanError && (
              <Alert color='red' title={t`Location`}>
                {locationScanError}
              </Alert>
            )}

            <QuickCountOrderRefField
              orderRef={orderRef}
              onOrderRefChange={setOrderRef}
              onOrderResolved={applyOrderRef}
              orderInputRef={orderRefInputRef}
            />

            <QuickCountQuantityField
              quantity={quantity}
              quantityInputRef={quantityInputRef}
              quantityOcrHighlight={quantityOcrHighlight}
              onQuantityChange={(value) => {
                setQuantityOcrHighlight(false);
                setQuantity(value);
              }}
            />

            <Group grow>
              <Button
                color='green'
                leftSection={<IconPlus size={18} />}
                loading={committing}
                disabled={!canCreateStock}
                onClick={() => commit('add')}
              >
                <Trans>Add</Trans>
              </Button>
              <Button
                color='red'
                leftSection={<IconMinus size={18} />}
                loading={committing}
                disabled={!canAdjustStock}
                onClick={() => commit('subtract')}
              >
                <Trans>Subtract</Trans>
              </Button>
            </Group>
          </Stack>
        </Card>
      )}
    </Stack>
  );
}

export default function QuickCount() {
  const user = useUserState();
  const [scanTarget, setScanTarget] = useState<QuickCountScanTarget>('placard');
  const [cameraAvailable, setCameraAvailable] = useState(true);
  const qtyPhotoFallbackRef = useRef<() => void>(() => {});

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
      <QuickCountScannerProvider
        scanTarget={scanTarget}
        setScanTarget={setScanTarget}
        cameraAvailable={cameraAvailable}
        setCameraAvailable={setCameraAvailable}
        onQtyPhotoFallback={() => qtyPhotoFallbackRef.current()}
      >
        <QuickCountWorkbench
          onRegisterQtyPhotoFallback={(open) => {
            qtyPhotoFallbackRef.current = open;
          }}
        />
      </QuickCountScannerProvider>
    </>
  );
}
