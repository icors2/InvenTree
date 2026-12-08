import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Card,
  Group,
  List,
  Loader,
  Stack,
  Text
} from '@mantine/core';
import { IconArrowsMove } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { sanitizeScannedBarcode } from '@lib/functions/shopFloorBarcode';
import { UserRoles } from '@lib/index';
import { showApiErrorMessage } from '../../functions/notifications';
import { postQuickCountBarcode } from '../../hooks/UseQuickCountBarcode';
import {
  type QuickCountMoveLocationPreview,
  type QuickCountMoveLocationResult,
  postQuickCountMoveLocation,
  postQuickCountMoveLocationPreview
} from '../../hooks/UseQuickCountMoveLocation';
import type { ReadPlacardResult } from '../../hooks/UseQuickCountReadPlacard';
import { useQuickCountScanRouter } from '../../hooks/UseQuickCountScanRouter';
import { quickCountStockLocationFromPayload } from '../../hooks/quickCountApiPayload';
import { useScanBurstBuffer } from '../../hooks/useScanBurstBuffer';
import { useUserState } from '../../states/UserState';
import { QuickCountLocationField } from './QuickCountLocationField';
import {
  type QuickCountScanTarget,
  useQuickCountScanner
} from './QuickCountScannerContext';
import { QuickCountSharedScanner } from './QuickCountSharedScanner';

const WEDGE_BURST_IDLE_MS = 500;

type MoveStep = 'source' | 'destination' | 'confirm' | 'success';

function previewErrorMessage(code: string | undefined): string | undefined {
  if (!code) {
    return undefined;
  }
  switch (code) {
    case 'same_location':
      return t`Source and destination must be different locations.`;
    case 'empty_source':
      return t`This location has no in-stock items to move.`;
    case 'destination_structural':
      return t`The destination is a parent location and cannot hold stock directly.`;
    case 'source_not_found':
    case 'destination_not_found':
    case 'location_not_found':
      return t`Location not found.`;
    case 'permission_denied':
      return t`You do not have permission to view stock for this move.`;
    default:
      return t`Could not load move preview.`;
  }
}

function locationLabel(info: { name: string; path?: string }): string {
  if (info.path?.trim()) {
    return info.path;
  }
  return info.name;
}

export function QuickCountMoveLocationPanel() {
  const user = useUserState();
  const { requestFieldSnap, setScanTarget } = useQuickCountScanner();

  const [step, setStep] = useState<MoveStep>('source');
  const [sourcePk, setSourcePk] = useState<number | null>(null);
  const [destinationPk, setDestinationPk] = useState<number | null>(null);
  const [sourceFieldKey, setSourceFieldKey] = useState(0);
  const [destinationFieldKey, setDestinationFieldKey] = useState(0);
  const [sourceScanError, setSourceScanError] = useState<string | undefined>();
  const [destinationScanError, setDestinationScanError] = useState<
    string | undefined
  >();
  const [scanError, setScanError] = useState<string | undefined>();
  const [scanning, setScanning] = useState(false);
  const [placardClearKey, setPlacardClearKey] = useState(0);
  const [preview, setPreview] = useState<QuickCountMoveLocationPreview | null>(
    null
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | undefined>();
  const [committing, setCommitting] = useState(false);
  const [result, setResult] = useState<QuickCountMoveLocationResult | null>(
    null
  );

  const activeScanTarget: QuickCountScanTarget = useMemo(() => {
    if (step === 'destination') {
      return 'move_destination';
    }
    if (step === 'source') {
      return 'move_source';
    }
    return 'location';
  }, [step]);

  useEffect(() => {
    if (step === 'source' || step === 'destination') {
      setScanTarget(activeScanTarget);
    }
  }, [activeScanTarget, setScanTarget, step]);

  const applySourcePk = useCallback(
    (pk: number) => {
      setSourcePk(pk);
      setSourceFieldKey((key) => key + 1);
      setSourceScanError(undefined);
      setScanError(undefined);
      setStep('destination');
      window.setTimeout(() => requestFieldSnap('move_destination'), 100);
    },
    [requestFieldSnap]
  );

  const applyDestinationPk = useCallback((pk: number) => {
    setDestinationPk(pk);
    setDestinationFieldKey((key) => key + 1);
    setDestinationScanError(undefined);
    setScanError(undefined);
    setStep((current) => (current === 'destination' ? 'confirm' : current));
  }, []);

  const stepRef = useRef(step);
  stepRef.current = step;

  const { routeBarcodesForTarget } = useQuickCountScanRouter({
    setOrderRef: () => {},
    applyPartFromApi: async () => {},
    applyLocationPk: (pk) => {
      if (stepRef.current === 'source') {
        applySourcePk(pk);
      } else if (stepRef.current === 'destination') {
        applyDestinationPk(pk);
      }
    },
    setScanError,
    setUnknownPartIpn: () => {},
    focusQuantity: () => {}
  });

  const resolveLocationForStep = useCallback(
    async (barcode: string, target: QuickCountScanTarget) => {
      const text = barcode.trim();
      if (!text) {
        return;
      }
      const setFieldError =
        target === 'move_source' ? setSourceScanError : setDestinationScanError;
      setFieldError(undefined);
      setScanning(true);
      try {
        const data = await postQuickCountBarcode(text);
        if (data.error) {
          setFieldError(data.error);
          return;
        }
        const pk = data.stocklocation?.pk;
        if (!pk) {
          setFieldError(t`Location not found`);
          return;
        }
        if (target === 'move_source') {
          applySourcePk(pk);
        } else {
          applyDestinationPk(pk);
        }
      } finally {
        setScanning(false);
      }
    },
    [applyDestinationPk, applySourcePk]
  );

  const runRouteBatch = useCallback(
    async (rawBarcodes: string[]) => {
      const barcodes = [
        ...new Set(
          rawBarcodes.map(sanitizeScannedBarcode).filter((value) => !!value)
        )
      ];
      if (barcodes.length === 0) {
        return;
      }
      setScanning(true);
      setScanError(undefined);
      try {
        const current = stepRef.current;
        const target: QuickCountScanTarget =
          current === 'destination' ? 'move_destination' : 'move_source';
        const matched = await routeBarcodesForTarget(barcodes, target);
        if (!matched && barcodes.length === 1) {
          await resolveLocationForStep(barcodes[0], target);
        }
      } finally {
        setScanning(false);
      }
    },
    [resolveLocationForStep, routeBarcodesForTarget]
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
    (placardResult: ReadPlacardResult, target: QuickCountScanTarget) => {
      if (placardResult.error) {
        setScanError(String(placardResult.error));
      }
      const resolved = quickCountStockLocationFromPayload(
        placardResult.stocklocation
      );
      if (
        !resolved ||
        (target !== 'location' &&
          target !== 'move_source' &&
          target !== 'move_destination')
      ) {
        return;
      }
      if (target === 'move_destination' || stepRef.current === 'destination') {
        applyDestinationPk(resolved.pk);
      } else {
        applySourcePk(resolved.pk);
      }
    },
    [applyDestinationPk, applySourcePk]
  );

  useEffect(() => {
    if (step !== 'confirm' || !sourcePk || !destinationPk) {
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(undefined);
    setPreview(null);

    void (async () => {
      try {
        const data = await postQuickCountMoveLocationPreview(
          sourcePk,
          destinationPk
        );
        if (cancelled) {
          return;
        }
        if (data.error) {
          setPreview(data);
          setPreviewError(previewErrorMessage(data.error));
          return;
        }
        setPreview(data);
      } catch (error) {
        if (cancelled) {
          return;
        }
        showApiErrorMessage({
          error,
          title: t`Move location`,
          message: t`Could not load move preview.`
        });
        setStep('destination');
      } finally {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [step, sourcePk, destinationPk]);

  const resetFlow = useCallback(() => {
    setStep('source');
    setSourcePk(null);
    setDestinationPk(null);
    setSourceFieldKey((key) => key + 1);
    setDestinationFieldKey((key) => key + 1);
    setSourceScanError(undefined);
    setDestinationScanError(undefined);
    setScanError(undefined);
    setPreview(null);
    setPreviewError(undefined);
    setResult(null);
    setPlacardClearKey((key) => key + 1);
    requestFieldSnap('move_source');
  }, [requestFieldSnap]);

  const canMove = user.hasChangeRole(UserRoles.stock);
  const showScanner = step === 'source' || step === 'destination';

  const confirmReady =
    step === 'confirm' &&
    !previewLoading &&
    preview &&
    !preview.error &&
    (preview.part_summary?.length ?? 0) > 0;

  const commitMove = useCallback(async () => {
    if (!sourcePk || !destinationPk || !preview || preview.error) {
      return;
    }
    if (!canMove) {
      setPreviewError(t`You do not have permission to transfer stock.`);
      return;
    }
    setCommitting(true);
    try {
      const data = await postQuickCountMoveLocation(sourcePk, destinationPk);
      if (data.error) {
        setPreviewError(previewErrorMessage(data.error));
        return;
      }
      setResult(data);
      setStep('success');
    } catch (error) {
      showApiErrorMessage({
        error,
        title: t`Move failed`,
        message: t`Stock transfer did not complete.`
      });
    } finally {
      setCommitting(false);
    }
  }, [canMove, destinationPk, preview, sourcePk]);

  return (
    <Stack gap='md' maw={640}>
      <Text c='dimmed' size='sm'>
        <Trans>
          Scan or snap the source location label, then the destination. Review
          the list before confirming — only items stored directly in the source
          bin move (not sub-locations).
        </Trans>
      </Text>

      {showScanner && (
        <QuickCountSharedScanner
          processing={scanning}
          scanError={scanError}
          placardClearKey={placardClearKey}
          hasPart={false}
          hasLocation={Boolean(sourcePk || destinationPk)}
          hasOrder={false}
          hasQty={false}
          onPlacardResult={(res, target) => applyReadPlacardResult(res, target)}
          onWedgeScan={handleWedgeScan}
        />
      )}

      {step === 'source' && (
        <Card withBorder p='md'>
          <Stack gap='md'>
            <Text fw={600}>
              <Trans>1. Source location</Trans>
            </Text>
            <QuickCountLocationField
              locationPk={sourcePk}
              locationFieldKey={sourceFieldKey}
              scanTarget='move_source'
              scanButtonLabel={t`Scan source at top camera`}
              onLocationResolved={applySourcePk}
              onLocationScanError={setSourceScanError}
            />
            {sourceScanError && (
              <Alert color='red' title={t`Location`}>
                {sourceScanError}
              </Alert>
            )}
          </Stack>
        </Card>
      )}

      {step === 'destination' && (
        <Card withBorder p='md'>
          <Stack gap='md'>
            <Text fw={600}>
              <Trans>2. Destination location</Trans>
            </Text>
            <QuickCountLocationField
              locationPk={destinationPk}
              locationFieldKey={destinationFieldKey}
              scanTarget='move_destination'
              scanButtonLabel={t`Scan destination at top camera`}
              onLocationResolved={applyDestinationPk}
              onLocationScanError={setDestinationScanError}
            />
            {destinationScanError && (
              <Alert color='red' title={t`Location`}>
                {destinationScanError}
              </Alert>
            )}
            <Group grow>
              <Button type='button' variant='default' onClick={resetFlow}>
                <Trans>Start over</Trans>
              </Button>
            </Group>
          </Stack>
        </Card>
      )}

      {step === 'confirm' && (
        <Card withBorder p='md'>
          <Stack gap='md'>
            <Text fw={600}>
              <Trans>3. Confirm move</Trans>
            </Text>
            {previewLoading && (
              <Group gap='sm'>
                <Loader size='sm' />
                <Text size='sm'>
                  <Trans>Loading items…</Trans>
                </Text>
              </Group>
            )}
            {preview?.source && preview?.destination && (
              <Stack gap={4}>
                <Text size='sm'>
                  <Trans>From: {locationLabel(preview.source)}</Trans>
                </Text>
                <Text size='sm'>
                  <Trans>To: {locationLabel(preview.destination)}</Trans>
                </Text>
              </Stack>
            )}
            {previewError && (
              <Alert color='red' title={t`Cannot move`}>
                {previewError}
              </Alert>
            )}
            {preview?.child_locations_with_stock &&
              preview.child_locations_with_stock.length > 0 && (
                <Alert color='yellow' variant='light' title={t`Sub-locations`}>
                  <Trans>
                    Stock in child locations below this bin is not included in
                    this move:
                  </Trans>
                  <List size='sm' mt='xs'>
                    {preview.child_locations_with_stock.map((row) => (
                      <List.Item key={row.pk}>
                        {row.path || row.name} ({row.stock_row_count}{' '}
                        <Trans>items</Trans>)
                      </List.Item>
                    ))}
                  </List>
                </Alert>
              )}
            {confirmReady && preview.part_summary && (
              <List size='sm'>
                {preview.part_summary.map((row) => (
                  <List.Item key={`${row.part_pk}-${row.order_ref ?? ''}`}>
                    {row.part_ipn || row.part_name}: {row.quantity}
                    {row.order_ref ? ` (MO/SO ${row.order_ref})` : ''}
                  </List.Item>
                ))}
              </List>
            )}
            <Group grow>
              <Button type='button' variant='default' onClick={resetFlow}>
                <Trans>Start over</Trans>
              </Button>
              <Button
                type='button'
                color='blue'
                leftSection={<IconArrowsMove size={18} />}
                loading={committing}
                disabled={!confirmReady || !canMove}
                onClick={() => void commitMove()}
              >
                <Trans>Move</Trans>
              </Button>
            </Group>
            {!canMove && (
              <Text size='sm' c='dimmed'>
                <Trans>
                  Transferring stock requires stock change permission.
                </Trans>
              </Text>
            )}
          </Stack>
        </Card>
      )}

      {step === 'success' && result?.source && result.destination && (
        <Alert color='green' title={t`Move complete`}>
          <Stack gap='sm'>
            <Text size='sm'>
              <Trans>
                Moved {result.moved_stock_row_count ?? 0} stock row(s) (
                {result.distinct_part_count ?? 0} part type(s)) from{' '}
                {locationLabel(result.source)} to{' '}
                {locationLabel(result.destination)}.
              </Trans>
            </Text>
            <Button type='button' onClick={resetFlow}>
              <Trans>Move another location</Trans>
            </Button>
          </Stack>
        </Alert>
      )}
    </Stack>
  );
}
