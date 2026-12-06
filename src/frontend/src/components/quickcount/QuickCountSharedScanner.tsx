import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Card,
  LoadingOverlay,
  Stack,
  Text
} from '@mantine/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import { StylishText } from '@lib/components/StylishText';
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
import { QuickCountPlacardSnapReview } from './QuickCountPlacardSnapReview';
import {
  type QuickCountScanTarget,
  useQuickCountScanner
} from './QuickCountScannerContext';
import { preparePlacardUploadJpeg } from './quickCountPlacardImage';

const TARGET_BANNER: Record<
  Exclude<QuickCountScanTarget, 'placard'>,
  string
> = {
  location: t`Snap or scan location — camera above`,
  order: t`Snap or scan MO/SO — camera above`,
  qty: t`Snap placard to read quantity — camera above`
};

type SnapState = {
  uploadBlob: Blob;
  nativeBlob: Blob;
  url: string;
  width: number;
  height: number;
  barcodes: PlacardBarcodeHit[];
};

export function QuickCountSharedScanner({
  processing,
  scanError,
  scanResetKey,
  hasPart,
  hasLocation,
  hasOrder,
  hasQty,
  onPlacardResult,
  onWedgeScan
}: Readonly<{
  processing: boolean;
  scanError?: string;
  scanResetKey: number;
  hasPart: boolean;
  hasLocation: boolean;
  hasOrder: boolean;
  hasQty: boolean;
  onPlacardResult: (
    result: ReadPlacardResult,
    target: QuickCountScanTarget
  ) => void;
  onWedgeScan: (barcode: string) => void;
}>) {
  const {
    scanTarget,
    snapRequestId,
    fileSnapRequestId,
    scannerSectionRef,
    setCameraAvailable,
    clearTargetScan
  } = useQuickCountScanner();

  const cameraRef = useRef<QuickCountCameraHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const filePromiseRef = useRef<((blob: Blob | null) => void) | null>(null);
  const [snapping, setSnapping] = useState(false);
  const [snap, setSnap] = useState<SnapState | null>(null);

  const discardSnap = useCallback(() => {
    if (snap?.url) {
      URL.revokeObjectURL(snap.url);
    }
    setSnap(null);
  }, [snap?.url]);

  useEffect(() => {
    if (scanResetKey > 0) {
      discardSnap();
    }
  }, [scanResetKey, discardSnap]);

  const expectForTarget = (
    target: QuickCountScanTarget
  ): 'placard' | 'location' | 'order' | 'qty' => {
    if (target === 'placard') {
      return 'placard';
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
      onPlacardResult(result, target);
      if (result.barcodes?.length) {
        setSnap((prev) =>
          prev ? { ...prev, barcodes: result.barcodes ?? prev.barcodes } : prev
        );
      }
      return result;
    },
    [onPlacardResult]
  );

  const ingestStill = useCallback(
    async (nativeBlob: Blob, target: QuickCountScanTarget) => {
      setSnapping(true);
      try {
        const {
          blob: uploadBlob,
          width,
          height
        } = await preparePlacardUploadJpeg(nativeBlob);
        discardSnap();
        const url = URL.createObjectURL(uploadBlob);
        const result = await runRead(uploadBlob, target);
        setSnap({
          uploadBlob,
          nativeBlob,
          url,
          width,
          height,
          barcodes: result.barcodes ?? []
        });
      } finally {
        setSnapping(false);
      }
    },
    [discardSnap, runRead]
  );

  const performSnap = useCallback(async () => {
    const target = scanTarget;
    let blob = await cameraRef.current?.takeSnapBlob();
    if (!blob) {
      blob = await new Promise<Blob | null>((resolve) => {
        filePromiseRef.current = resolve;
        fileRef.current?.click();
      });
    }
    if (blob) {
      await ingestStill(blob, target);
    }
  }, [ingestStill, scanTarget]);

  useEffect(() => {
    if (snapRequestId > 0) {
      void performSnap();
    }
  }, [snapRequestId, performSnap]);

  useEffect(() => {
    if (fileSnapRequestId <= 0) {
      return;
    }
    void (async () => {
      const blob = await new Promise<Blob | null>((resolve) => {
        filePromiseRef.current = resolve;
        fileRef.current?.click();
      });
      if (blob) {
        await ingestStill(blob, scanTarget);
      }
    })();
  }, [fileSnapRequestId, scanTarget, ingestStill]);

  const banner =
    scanTarget !== 'placard' ? TARGET_BANNER[scanTarget] : undefined;

  const retryCrop = async (crop: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }) => {
    if (!snap) {
      return;
    }
    setSnapping(true);
    try {
      await runRead(snap.uploadBlob, scanTarget, { crop, cropRetry: true });
    } finally {
      setSnapping(false);
    }
  };

  const tapBarcode = async (hit: PlacardBarcodeHit) => {
    if (!snap?.uploadBlob || !hit.bbox) {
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

  return (
    <div ref={scannerSectionRef}>
      <Card withBorder p='md'>
        <Stack gap='sm'>
          <StylishText size='lg'>{t`Camera`}</StylishText>

          {banner && (
            <Alert color='blue' variant='light' p='xs'>
              {banner}
            </Alert>
          )}

          {!snap && (
            <>
              <QuickCountCameraPreview
                ref={cameraRef}
                resetKey={scanResetKey}
                onAvailabilityChange={setCameraAvailable}
              />
              <Button
                size='lg'
                fullWidth
                loading={snapping || processing}
                onClick={() => void performSnap()}
              >
                <Trans>Snap placard</Trans>
              </Button>
              <Text size='xs' c='dimmed' ta='center'>
                <Trans>
                  Live preview only — tap Snap when the placard is in focus.
                </Trans>
              </Text>
            </>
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
                discardSnap();
                clearTargetScan();
              }}
              onBarcodeTap={(hit) => void tapBarcode(hit)}
            />
          )}

          <input
            ref={fileRef}
            type='file'
            accept='image/jpeg,image/png,image/*'
            capture='environment'
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0] ?? null;
              filePromiseRef.current?.(file);
              filePromiseRef.current = null;
              event.currentTarget.value = '';
            }}
          />

          <LoadingOverlay visible={snapping || processing} />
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
