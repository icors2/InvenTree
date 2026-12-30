import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Alert, Card, LoadingOverlay, Stack, Text } from '@mantine/core';

import { StylishText } from '@lib/components/StylishText';
import BarcodeCameraInput from '../barcodes/BarcodeCameraInput';
import BarcodeKeyboardInput from '../barcodes/BarcodeKeyboardInput';
import {
  type QuickCountScanTarget,
  useQuickCountScanner
} from './QuickCountScannerContext';

function bannerForTarget(target: QuickCountScanTarget): string | undefined {
  if (target === 'move_source') {
    return t`Scan source location with the barcode scanner above`;
  }
  if (target === 'move_destination') {
    return t`Scan destination location with the barcode scanner above`;
  }
  if (target === 'location') {
    return t`Scan location with the barcode scanner above`;
  }
  if (target === 'part') {
    return t`Scan part IPN with the barcode scanner above`;
  }
  if (target === 'order') {
    return t`Scan MO/SO with the barcode scanner above`;
  }
  return undefined;
}

/**
 * Inline live Barcode / QR scanner used on Quick Count tabs that only need
 * structured barcodes (no placard photo snap or Camera/Barcode mode switcher).
 */
export function QuickCountInlineBarcodeScanner({
  active = true,
  processing,
  scanError,
  sessionResetKey,
  onWedgeScan
}: Readonly<{
  /** When false, releases the camera (used before unmount on tab change). */
  active?: boolean;
  processing: boolean;
  scanError?: string;
  sessionResetKey: number;
  onWedgeScan: (barcode: string) => void;
}>) {
  const { scanTarget, scannerSectionRef, setCameraAvailable } =
    useQuickCountScanner();

  const banner = bannerForTarget(scanTarget);
  const cameraLive = active && !processing;

  return (
    <div ref={scannerSectionRef}>
      <Card withBorder p='md'>
        <Stack gap='sm'>
          <StylishText size='lg'>
            <Trans>Barcode / QR Scanner</Trans>
          </StylishText>

          <BarcodeCameraInput
            onScan={onWedgeScan}
            placardScanMode
            autoStartCamera={active}
            analysisActive={cameraLive}
            sessionResetKey={sessionResetKey}
            onCameraAvailabilityChange={setCameraAvailable}
          />
          <BarcodeKeyboardInput
            onScan={onWedgeScan}
            processing={processing}
            actionText={t`Scan`}
            ariaLabel='quick-count-move-barcode-input'
            autoFocus
            showSubmitButton={false}
          />

          {banner && (
            <Alert color='blue' variant='light' p='xs'>
              <Text size='sm'>{banner}</Text>
            </Alert>
          )}

          <Text size='xs' c='dimmed' ta='center'>
            <Trans>
              Scan location barcodes or QR codes with the live scanner above, or
              use a handheld wedge scanner in the input field.
            </Trans>
          </Text>

          <LoadingOverlay visible={processing} />
          {scanError && (
            <Alert color='red' title={t`Error`} p='xs'>
              {scanError}
            </Alert>
          )}
        </Stack>
      </Card>
    </div>
  );
}
