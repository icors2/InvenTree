import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Group,
  LoadingOverlay,
  SegmentedControl,
  Stack,
  Text
} from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { showNotification } from '@mantine/notifications';
import { useCallback, useEffect, useRef, useState } from 'react';

import { StylishText } from '@lib/components/StylishText';
import BarcodeCameraInput from '../barcodes/BarcodeCameraInput';
import type { ReadPlacardResult } from '../../hooks/UseQuickCountReadPlacard';
import {
  type PlacardBarcodeHit,
  postReadPlacard
} from '../../hooks/UseQuickCountReadPlacard';
import BarcodeKeyboardInput from '../barcodes/BarcodeKeyboardInput';
import {
  type QuickCountCameraHandle,
  QuickCountCameraPreview
} from './QuickCountCameraPreview';
import { QuickCountPartField } from './QuickCountPartField';
import { QuickCountPlacardSnapReview } from './QuickCountPlacardSnapReview';
import {
  type QuickCountScanTarget,
  useQuickCountScanner
} from './QuickCountScannerContext';
import { isAppleMobileDevice } from './quickCountCaptureEnv';
import { preparePlacardUploadJpeg } from './quickCountPlacardImage';
import { shouldKeepQuickCountCameraPreviewActive } from './quickCountCameraPreviewPolicy';
import {
  type QuickCountPrimaryScanMethod,
  QUICK_COUNT_PRIMARY_SCAN_METHOD_KEY
} from './quickCountScanMethod';
import { setQuickCountSnapClientMeta } from './quickCountSnapClientMeta';
import { logSnapDebug } from './quickCountSnapDebug';

const SNAP_FLOW_TIMEOUT_MS = 25_000;

const TARGET_BANNER: Record<
  Exclude<QuickCountScanTarget, 'placard'>,
  string
> = {
  part: t`Snap or scan part IPN — camera above`,
  location: t`Snap or scan location — camera above`,
  move_source: t`Snap or scan source location — camera above`,
  move_destination: t`Snap or scan destination location — camera above`,
  order: t`Snap or scan MO/SO — camera above`,
  qty: t`Snap placard to read quantity — camera above`
};

function withSnapTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('snap_timeout'));
    }, timeoutMs);
    promise
      .then((value) => {
        window.clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        window.clearTimeout(timer);
        reject(error);
      });
  });
}

type SnapState = {
  url: string;
  width: number;
  height: number;
  barcodes: PlacardBarcodeHit[];
};

export function QuickCountSharedScanner({
  countTabActive = true,
  processing,
  scanError,
  placardClearKey,
  hasPart,
  hasLocation,
  hasOrder,
  hasQty,
  onPlacardResult,
  onWedgeScan,
  onlyFillEmptyPlacardFields = false,
  onPlacardRetakeRequested,
  onPlacardCaptureFailed,
  partFieldValue,
  showPartMissingFromPlacard,
  onPartFieldTyping,
  onPartFieldResolved,
  onUnknownPartIpn,
  onPartFieldScanError
}: Readonly<{
  /** When false (e.g. user left the Count tab), placard camera tracks must release. */
  countTabActive?: boolean;
  processing: boolean;
  scanError?: string;
  placardClearKey: number;
  hasPart: boolean;
  hasLocation: boolean;
  hasOrder: boolean;
  hasQty: boolean;
  onPlacardResult: (
    result: ReadPlacardResult,
    target: QuickCountScanTarget,
    options?: { onlyFillEmpty?: boolean }
  ) => void;
  onWedgeScan: (barcode: string) => void;
  onlyFillEmptyPlacardFields?: boolean;
  onPlacardRetakeRequested?: () => void;
  onPlacardCaptureFailed?: () => void;
  partFieldValue?: string;
  showPartMissingFromPlacard?: boolean;
  onPartFieldTyping?: () => void;
  onPartFieldResolved?: (part: unknown) => void;
  onUnknownPartIpn?: (ipn: string) => void;
  onPartFieldScanError?: (message: string | undefined) => void;
}>) {
  const { scanTarget, scannerSectionRef, setCameraAvailable, clearTargetScan } =
    useQuickCountScanner();

  const cameraRef = useRef<QuickCountCameraHandle>(null);
  const skipInitialPlacardResumeRef = useRef(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const filePromiseRef = useRef<((blob: Blob | null) => void) | null>(null);
  const filePickerTimerRef = useRef<number | null>(null);
  const snapUploadRef = useRef<Blob | null>(null);
  const snapStateRef = useRef<SnapState | null>(null);
  const [snapping, setSnapping] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [snap, setSnap] = useState<SnapState | null>(null);
  const [placardCameraExpanded, setPlacardCameraExpanded] = useState(false);
  const [primaryScanMethod, setPrimaryScanMethod] =
    useLocalStorage<QuickCountPrimaryScanMethod>({
      key: QUICK_COUNT_PRIMARY_SCAN_METHOD_KEY,
      defaultValue: 'camera'
    });
  const showNativeCameraOption = isAppleMobileDevice();
  const barcodeScanMode = primaryScanMethod === 'barcode';
  const cameraPreviewActive =
    countTabActive &&
    shouldKeepQuickCountCameraPreviewActive(
      primaryScanMethod,
      placardCameraExpanded
    );

  useEffect(() => {
    if (!countTabActive) {
      cameraRef.current?.stopPreview();
    }
  }, [countTabActive]);

  useEffect(() => {
    snapStateRef.current = snap;
  }, [snap]);

  const releaseSnapAssets = useCallback(() => {
    const current = snapStateRef.current;
    if (current?.url) {
      URL.revokeObjectURL(current.url);
    }
    snapUploadRef.current = null;
    snapStateRef.current = null;
    setSnap(null);
    logSnapDebug('snap_assets_released');
  }, []);

  const returnToLivePreview = useCallback(() => {
    releaseSnapAssets();
    void cameraRef.current?.resumeLivePreview();
  }, [releaseSnapAssets]);

  useEffect(() => {
    if (placardClearKey > 0) {
      releaseSnapAssets();
      clearTargetScan();
    }
  }, [placardClearKey, releaseSnapAssets, clearTargetScan]);

  useEffect(() => {
    if (scanTarget !== 'placard') {
      skipInitialPlacardResumeRef.current = true;
      releaseSnapAssets();
      return;
    }
    if (barcodeScanMode && !placardCameraExpanded) {
      cameraRef.current?.stopPreview();
      return;
    }
    if (skipInitialPlacardResumeRef.current) {
      skipInitialPlacardResumeRef.current = false;
      return;
    }
    void cameraRef.current?.resumeLivePreview();
  }, [
    barcodeScanMode,
    placardCameraExpanded,
    scanTarget,
    releaseSnapAssets
  ]);

  const expectForTarget = (
    target: QuickCountScanTarget
  ): 'placard' | 'part' | 'location' | 'order' | 'qty' => {
    if (target === 'placard') {
      return 'placard';
    }
    if (target === 'move_source' || target === 'move_destination') {
      return 'location';
    }
    return target;
  };

  const runRead = useCallback(
    async (
      uploadBlob: Blob,
      target: QuickCountScanTarget,
      options?: {
        crop?: { left: number; top: number; right: number; bottom: number };
        cropRetry?: boolean;
      }
    ) => {
      const result = await postReadPlacard(uploadBlob, {
        expect: expectForTarget(target),
        crop: options?.crop,
        cropRetry: options?.cropRetry
      });
      onPlacardResult(result, target, {
        onlyFillEmpty: target === 'placard' && onlyFillEmptyPlacardFields
      });
      if (result.barcodes?.length) {
        setSnap((prev) =>
          prev ? { ...prev, barcodes: result.barcodes ?? prev.barcodes } : prev
        );
      }
      return result;
    },
    [onPlacardResult, onlyFillEmptyPlacardFields]
  );

  const ingestStill = useCallback(
    async (
      nativeBlob: Blob,
      target: QuickCountScanTarget,
      ingestOptions?: { keepReview?: boolean }
    ) => {
      setSnapping(true);
      try {
        const {
          blob: uploadBlob,
          width,
          height
        } = await preparePlacardUploadJpeg(nativeBlob);
        setQuickCountSnapClientMeta({
          uploadWidth: width,
          uploadHeight: height,
          uploadBytes: uploadBlob.size,
          sourceBytes: nativeBlob.size,
          scanTarget: target,
          square: width === height
        });
        logSnapDebug('upload_prepared', {
          width,
          height,
          longEdge: Math.max(width, height),
          square: width === height,
          bytes: uploadBlob.size,
          sourceBytes: nativeBlob.size,
          nativeUpload: true
        });
        releaseSnapAssets();
        snapUploadRef.current = uploadBlob;
        const url = URL.createObjectURL(uploadBlob);
        const result = await runRead(uploadBlob, target);
        const keepReview = ingestOptions?.keepReview ?? target === 'placard';
        if (keepReview) {
          setSnap({
            url,
            width,
            height,
            barcodes: result.barcodes ?? []
          });
        } else {
          releaseSnapAssets();
          clearTargetScan();
        }
      } finally {
        setSnapping(false);
      }
    },
    [clearTargetScan, releaseSnapAssets, runRead]
  );

  const finishFilePicker = useCallback((blob: Blob | null) => {
    if (filePickerTimerRef.current !== null) {
      window.clearTimeout(filePickerTimerRef.current);
      filePickerTimerRef.current = null;
    }
    filePromiseRef.current = null;
    if (blob) {
      logSnapDebug('file_input_selected', { bytes: blob.size });
    } else {
      logSnapDebug('file_input_cancelled');
    }
    void cameraRef.current?.startPreview();
  }, []);

  const pickNativeCameraStill = useCallback((): Promise<Blob | null> => {
    cameraRef.current?.stopPreview();
    logSnapDebug('file_input_open', { explicit: true });
    return new Promise((resolve) => {
      filePromiseRef.current = (blob) => {
        finishFilePicker(blob);
        resolve(blob);
      };
      if (filePickerTimerRef.current !== null) {
        window.clearTimeout(filePickerTimerRef.current);
      }
      filePickerTimerRef.current = window.setTimeout(() => {
        if (filePromiseRef.current) {
          finishFilePicker(null);
          resolve(null);
        }
      }, 120_000);
      fileRef.current?.click();
    });
  }, [finishFilePicker]);

  const performInPageSnap = useCallback(async () => {
    const target = scanTarget;
    setSnapping(true);
    try {
      await withSnapTimeout(
        (async () => {
          const ready =
            (await cameraRef.current?.ensurePreviewReady(12_000)) ?? false;
          if (!ready) {
            setCameraAvailable(false);
            showNotification({
              color: 'red',
              title: t`Camera not ready`,
              message: t`Allow camera access or try again. The preview timed out.`
            });
            return;
          }
          setCameraAvailable(true);

          let blob = (await cameraRef.current?.takeSnapBlob()) ?? null;
          if (!blob && !cameraRef.current?.hasLiveTrack()) {
            blob = (await cameraRef.current?.takeSnapBlob()) ?? null;
          }

          if (!blob) {
            logSnapDebug('in_page_capture_exhausted');
            if (target === 'placard') {
              onPlacardCaptureFailed?.();
            }
            showNotification({
              color: 'orange',
              title: t`In-page camera snap failed`,
              message: showNativeCameraOption
                ? t`Use “Use iPad camera app” below if the live preview will not capture.`
                : t`Check camera permission and try again.`
            });
            return;
          }

          await ingestStill(blob, target, {
            keepReview: target === 'placard'
          });
        })(),
        SNAP_FLOW_TIMEOUT_MS
      );
    } catch (error) {
      if ((error as Error)?.message === 'snap_timeout') {
        showNotification({
          color: 'red',
          title: t`Camera timed out`,
          message: t`Snap took too long. Cancel field scan or try again.`
        });
      }
    } finally {
      setSnapping(false);
    }
  }, [
    ingestStill,
    onPlacardCaptureFailed,
    scanTarget,
    setCameraAvailable,
    showNativeCameraOption
  ]);

  const performNativeCameraSnap = useCallback(async () => {
    const target = scanTarget;
    setSnapping(true);
    try {
      const blob = await pickNativeCameraStill();
      if (blob) {
        await ingestStill(blob, target, { keepReview: target === 'placard' });
      }
    } finally {
      setSnapping(false);
    }
  }, [ingestStill, pickNativeCameraStill, scanTarget]);

  const snapButtonLabel =
    scanTarget === 'placard'
      ? t`Snap placard`
      : scanTarget === 'location'
        ? t`Snap location`
        : scanTarget === 'order'
          ? t`Snap MO/SO`
          : t`Snap for quantity`;

  const banner =
    scanTarget !== 'placard'
      ? barcodeScanMode
        ? scanTarget === 'part'
          ? t`Scan part IPN with the barcode scanner above`
          : scanTarget === 'order'
            ? t`Scan MO/SO with the barcode scanner above`
            : scanTarget === 'qty'
              ? t`Scan quantity barcode or snap placard (expand photo snap below)`
              : t`Scan location with the barcode scanner above`
        : TARGET_BANNER[scanTarget]
      : undefined;

  const placardPartField =
    scanTarget === 'placard' &&
    onPartFieldResolved &&
    onUnknownPartIpn &&
    onPartFieldTyping &&
    onPartFieldScanError ? (
      <QuickCountPartField
        displayValue={partFieldValue ?? ''}
        showMissingFromPlacard={Boolean(showPartMissingFromPlacard)}
        onTyping={onPartFieldTyping}
        onPartResolved={onPartFieldResolved}
        onUnknownPartIpn={onUnknownPartIpn}
        onScanError={onPartFieldScanError}
      />
    ) : null;

  const retryCrop = async (crop: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }) => {
    const uploadBlob = snapUploadRef.current;
    if (!uploadBlob) {
      return;
    }
    setSnapping(true);
    try {
      await runRead(uploadBlob, scanTarget, { crop, cropRetry: true });
    } finally {
      setSnapping(false);
    }
  };

  const tapBarcode = async (hit: PlacardBarcodeHit) => {
    if (!snap || !hit.bbox) {
      return;
    }
    const { left, top, right, bottom } = hit.bbox;
    const pad = 8;
    const norm = {
      left: Math.max(0, (left - pad) / snap.width),
      top: Math.max(0, (top - pad) / snap.height),
      right: Math.min(1, (right + pad) / snap.width),
      bottom: Math.min(1, (bottom + pad) / snap.height)
    };
    await retryCrop(norm);
  };

  const cameraPrimaryUi = cameraPreviewActive ? (
    <>
      <QuickCountCameraPreview
        ref={cameraRef}
        resetKey={0}
        autoStart={cameraPreviewActive}
        hidden={Boolean(snap)}
        onAvailabilityChange={setCameraAvailable}
        onPreviewReadyChange={setPreviewReady}
      />

      {!snap && (
        <>
          <Button
            type='button'
            size='lg'
            fullWidth
            loading={snapping || processing}
            disabled={!previewReady}
            onClick={() => void performInPageSnap()}
          >
            {snapButtonLabel}
          </Button>
          {showNativeCameraOption && (
            <Button
              type='button'
              variant='light'
              size='compact-md'
              fullWidth
              loading={snapping || processing}
              onClick={() => void performNativeCameraSnap()}
            >
              <Trans>Use iPad camera app</Trans>
            </Button>
          )}
          <Text size='xs' c='dimmed' ta='center'>
            <Trans>
              Snap uses the live preview above. The iPad camera app is optional
              and opens only from the button below it.
            </Trans>
          </Text>
        </>
      )}
    </>
  ) : null;

  return (
    <div ref={scannerSectionRef}>
      <Card withBorder p='md'>
        <Stack gap='sm'>
          <SegmentedControl
            fullWidth
            value={primaryScanMethod}
            onChange={(value) => {
              const next = value as QuickCountPrimaryScanMethod;
              if (next === 'barcode') {
                setPlacardCameraExpanded(false);
                cameraRef.current?.stopPreview();
              }
              setPrimaryScanMethod(next);
            }}
            data={[
              { label: t`Camera`, value: 'camera' },
              { label: t`Barcode / QR Scanner`, value: 'barcode' }
            ]}
          />

          <StylishText size='lg'>
            {barcodeScanMode ? t`Barcode / QR Scanner` : t`Camera`}
          </StylishText>

          {barcodeScanMode && (
            <Stack gap='sm'>
              <BarcodeCameraInput
                onScan={onWedgeScan}
                placardScanMode
                autoStartCamera
                analysisActive={!processing}
                sessionResetKey={placardClearKey}
                onCameraAvailabilityChange={setCameraAvailable}
              />
              <BarcodeKeyboardInput
                onScan={onWedgeScan}
                processing={processing}
                actionText={t`Scan`}
                ariaLabel='quick-count-main-barcode-input'
                autoFocus
                showSubmitButton={false}
              />
              {placardPartField}
              <Button
                type='button'
                variant='subtle'
                size='compact-sm'
                onClick={() => setPlacardCameraExpanded((open) => !open)}
              >
                {placardCameraExpanded ? (
                  <Trans>Hide placard photo snap</Trans>
                ) : (
                  <Trans>Snap placard photo instead</Trans>
                )}
              </Button>
              <Collapse expanded={placardCameraExpanded}>
                {placardCameraExpanded ? cameraPrimaryUi : null}
              </Collapse>
            </Stack>
          )}

          {!barcodeScanMode && cameraPrimaryUi}
          {!barcodeScanMode && !snap && placardPartField}

          {banner && (
            <Alert color='blue' variant='light' p='xs'>
              <Group justify='space-between' wrap='nowrap' gap='xs'>
                <Text size='sm' style={{ flex: 1 }}>
                  {banner}
                </Text>
                <Button
                  type='button'
                  size='compact-xs'
                  variant='subtle'
                  onClick={() => clearTargetScan()}
                >
                  <Trans>Cancel</Trans>
                </Button>
              </Group>
            </Alert>
          )}

          {snap && (
            <QuickCountPlacardSnapReview
              imageUrl={snap.url}
              imageWidth={snap.width}
              imageHeight={snap.height}
              barcodes={snap.barcodes}
              hasPart={hasPart}
              hasLocation={hasLocation}
              hasOrder={hasOrder}
              hasQty={hasQty}
              busy={snapping || processing}
              focusHint={expectForTarget(scanTarget)}
              onRetryCrop={(crop) => void retryCrop(crop)}
              onDismiss={() => {
                returnToLivePreview();
                clearTargetScan();
              }}
              onRetakePlacard={() => {
                onPlacardRetakeRequested?.();
                returnToLivePreview();
                logSnapDebug('placard_retake_live_preview');
              }}
              onBarcodeTap={(hit) => void tapBarcode(hit)}
            />
          )}

          {snap && placardPartField}

          <input
            ref={fileRef}
            type='file'
            accept='image/jpeg,image/png,image/*'
            capture='environment'
            hidden
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0] ?? null;
              filePromiseRef.current?.(file);
              event.currentTarget.value = '';
            }}
          />

          <LoadingOverlay visible={snapping || processing} />
          {scanError && (
            <Alert color='red' title={t`Error`} p='xs'>
              {scanError}
            </Alert>
          )}

          {!barcodeScanMode && (
            <BarcodeKeyboardInput
              onScan={onWedgeScan}
              processing={processing}
              actionText={t`Scan`}
              ariaLabel='quick-count-main-wedge-input'
              autoFocus={false}
              showSubmitButton={false}
            />
          )}
          {barcodeScanMode && (
            <Text size='xs' c='dimmed' ta='center'>
              <Trans>
                Scan structured placard QR codes or standard barcodes with the
                live scanner above, or use a handheld wedge scanner in the input
                field.
              </Trans>
            </Text>
          )}
        </Stack>
      </Card>
    </div>
  );
}
