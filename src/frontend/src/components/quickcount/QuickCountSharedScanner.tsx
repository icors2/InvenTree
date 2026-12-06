import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Card,
  Group,
  LoadingOverlay,
  Stack,
  Text
} from '@mantine/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import { StylishText } from '@lib/components/StylishText';
import BarcodeCameraInput, {
  type BarcodeCameraHandle
} from '../barcodes/BarcodeCameraInput';
import BarcodeKeyboardInput from '../barcodes/BarcodeKeyboardInput';
import { QuickCountPlacardChecklist } from './QuickCountPlacardChecklist';
import {
  type QuickCountScanTarget,
  useQuickCountScanner
} from './QuickCountScannerContext';

const PLACARD_SESSION_MS = 8000;
const PLACARD_BARCODE_DEBOUNCE_MS = 400;
const PLACARD_OCR_INTERVAL_MS = 700;

const TARGET_BANNER: Record<QuickCountScanTarget, string> = {
  placard: '',
  location: t`Scan location — use the camera above`,
  order: t`Scan MO/SO — use the camera above`,
  qty: t`Read quantity from placard — use the camera above`
};

export function QuickCountSharedScanner({
  processing,
  scanError,
  scanResetKey,
  hasPart,
  hasLocation,
  hasOrder,
  hasQty,
  placardCaptureActive,
  onBarcodes,
  onTargetBarcodes,
  onOcrFrame,
  onWedgeScan
}: Readonly<{
  processing: boolean;
  scanError?: string;
  scanResetKey: number;
  hasPart: boolean;
  hasLocation: boolean;
  hasOrder: boolean;
  hasQty: boolean;
  placardCaptureActive: boolean;
  onBarcodes: (barcodes: string[]) => void;
  onTargetBarcodes: (
    barcodes: string[],
    target: QuickCountScanTarget
  ) => Promise<boolean>;
  onOcrFrame: (frame: Blob) => Promise<void>;
  onWedgeScan: (barcode: string) => void;
}>) {
  const { scanTarget, clearTargetScan, scannerSectionRef, setCameraAvailable } =
    useQuickCountScanner();

  const cameraRef = useRef<BarcodeCameraHandle>(null);
  const [sessionActive, setSessionActive] = useState(false);
  const [sessionDone, setSessionDone] = useState(false);
  const sessionDeadlineRef = useRef<number | null>(null);
  const ocrTimerRef = useRef<number | null>(null);
  const ocrInFlightRef = useRef(false);
  const qtyOcrPendingRef = useRef(false);

  const placardComplete = hasPart && hasLocation && hasOrder && hasQty;

  const placardAnalysisActive =
    placardCaptureActive && !placardComplete && !sessionDone && sessionActive;

  const cameraAnalysisActive =
    scanTarget !== 'placard' ? true : placardAnalysisActive;

  const banner =
    scanTarget !== 'placard' ? TARGET_BANNER[scanTarget] : undefined;

  const endSession = useCallback(() => {
    setSessionDone(true);
    if (sessionDeadlineRef.current !== null) {
      window.clearTimeout(sessionDeadlineRef.current);
      sessionDeadlineRef.current = null;
    }
  }, []);

  const startSession = useCallback(() => {
    setSessionActive(true);
    setSessionDone(false);
    if (sessionDeadlineRef.current !== null) {
      window.clearTimeout(sessionDeadlineRef.current);
    }
    sessionDeadlineRef.current = window.setTimeout(() => {
      endSession();
    }, PLACARD_SESSION_MS);
  }, [endSession]);

  useEffect(() => {
    if (placardComplete && sessionActive) {
      endSession();
    }
  }, [placardComplete, sessionActive, endSession]);

  useEffect(() => {
    if (scanResetKey > 0) {
      setSessionActive(false);
      setSessionDone(false);
      qtyOcrPendingRef.current = false;
    }
  }, [scanResetKey]);

  useEffect(() => {
    if (scanTarget === 'qty') {
      qtyOcrPendingRef.current = true;
    }
  }, [scanTarget]);

  useEffect(() => {
    if (!cameraAnalysisActive && ocrTimerRef.current !== null) {
      window.clearInterval(ocrTimerRef.current);
      ocrTimerRef.current = null;
    }
    if (!cameraAnalysisActive || hasQty) {
      return;
    }

    const tick = () => {
      if (ocrInFlightRef.current) {
        return;
      }
      void (async () => {
        const blob = await cameraRef.current?.captureOcrFrame();
        if (!blob) {
          return;
        }
        ocrInFlightRef.current = true;
        try {
          await onOcrFrame(blob);
        } finally {
          ocrInFlightRef.current = false;
        }
      })();
    };

    ocrTimerRef.current = window.setInterval(tick, PLACARD_OCR_INTERVAL_MS);
    void tick();

    return () => {
      if (ocrTimerRef.current !== null) {
        window.clearInterval(ocrTimerRef.current);
        ocrTimerRef.current = null;
      }
    };
  }, [cameraAnalysisActive, hasQty, onOcrFrame]);

  const handleMultiScan = useCallback(
    (barcodes: string[]) => {
      if (!sessionActive && placardCaptureActive) {
        startSession();
      }
      if (scanTarget === 'placard') {
        onBarcodes(barcodes);
        return;
      }
      void (async () => {
        const matched = await onTargetBarcodes(barcodes, scanTarget);
        if (matched && scanTarget !== 'qty') {
          clearTargetScan();
        }
      })();
    },
    [
      clearTargetScan,
      onBarcodes,
      onTargetBarcodes,
      placardCaptureActive,
      scanTarget,
      sessionActive,
      startSession
    ]
  );

  return (
    <div ref={scannerSectionRef}>
      <Card withBorder p='md'>
        <Stack gap='sm'>
          <Group justify='space-between' wrap='wrap' gap='xs'>
            <StylishText size='lg'>{t`Scan`}</StylishText>
            {sessionActive && !placardComplete && (
              <Button size='compact-sm' variant='subtle' onClick={endSession}>
                <Trans>Done scanning</Trans>
              </Button>
            )}
          </Group>

          {banner && (
            <Alert color='blue' variant='light' p='xs'>
              {banner}
            </Alert>
          )}

          {sessionActive && (
            <QuickCountPlacardChecklist
              hasPart={hasPart}
              hasLocation={hasLocation}
              hasOrder={hasOrder}
              hasQty={hasQty}
            />
          )}

          {placardComplete && sessionDone && (
            <Text size='sm' c='dimmed'>
              <Trans>
                Placard captured — confirm fields below, then Add or Subtract.
              </Trans>
            </Text>
          )}

          <LoadingOverlay visible={processing} />
          <BarcodeCameraInput
            ref={cameraRef}
            placardScanMode
            continuousBarcodeAccumulation
            collectWindowMs={PLACARD_BARCODE_DEBOUNCE_MS}
            analysisActive={cameraAnalysisActive}
            autoStartCamera
            deferPlacardOcrToParent
            sessionResetKey={scanResetKey}
            onMultiScan={handleMultiScan}
            onScan={(code) => handleMultiScan([code])}
            onCameraAvailabilityChange={(available) => {
              setCameraAvailable(available);
              if (available && placardCaptureActive && !sessionActive) {
                startSession();
              }
            }}
          />

          {scanError && (
            <Alert color='red' title={t`Error`} p='xs'>
              {scanError}
            </Alert>
          )}

          <BarcodeKeyboardInput
            onScan={onWedgeScan}
            processing={processing}
            actionText={t`Scan`}
            ariaLabel='quick-count-main-wedge-input'
            autoFocus={false}
            showSubmitButton={false}
          />
        </Stack>
      </Card>
    </div>
  );
}
