import { t } from '@lingui/core/macro';
import {
  Alert,
  Box,
  Card,
  Divider,
  LoadingOverlay,
  SegmentedControl,
  type SegmentedControlItem,
  Stack,
  Tooltip
} from '@mantine/core';
import { IconCamera, IconScan } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { Boundary } from '@lib/components/Boundary';
import { useLocalStorage } from '@mantine/hooks';
import { useGlobalSettingsState } from '../../states/SettingsStates';
import BarcodeCameraInput from './BarcodeCameraInput';
import BarcodeKeyboardInput from './BarcodeKeyboardInput';

export type BarcodeInputProps = {
  onScan: (barcode: string) => void;
  /** When the camera detects multiple codes in one frame, receive them together. */
  onMultiScan?: (barcodes: string[]) => void;
  processing?: boolean;
  /** Override keyboard input aria-label (default: barcode-scan-keyboard-input). */
  ariaLabel?: string;
  /** Focus keyboard input on mount (default: true). */
  autoFocus?: boolean;
  /** Show submit button below keyboard input (default: true). */
  showSubmitButton?: boolean;
  error?: string;
  label?: string;
  actionText?: string;
  resetKey?: number;
  /**
   * When > 0, accumulate distinct camera reads for this many ms before
   * calling onMultiScan (or onScan for a single value).
   */
  collectWindowMs?: number;
  /** Wider scan region and 1D symbologies for shop-floor placards (iPad Safari). */
  placardScanMode?: boolean;
  /** JPEG still frame for server-side placard QTY OCR while the camera is open. */
  onPlacardOcrFrame?: (frame: Blob) => void;
  /** When false, keep the camera stream but pause barcode decode loops. */
  analysisActive?: boolean;
  /** Start the camera automatically when mounted (Quick Count). */
  autoStartCamera?: boolean;
  /** Keep accumulating distinct barcodes for the placard session (debounced multi-scan). */
  continuousBarcodeAccumulation?: boolean;
  /** Parent schedules placard OCR; camera only captures frames on request. */
  deferPlacardOcrToParent?: boolean;
  sessionResetKey?: number;
  onCameraAvailabilityChange?: (available: boolean) => void;
};

export function BarcodeInput({
  onScan,
  onMultiScan,
  error,
  processing,
  ariaLabel,
  autoFocus = true,
  showSubmitButton = true,
  label = t`Barcode`,
  actionText = t`Scan`,
  resetKey,
  collectWindowMs,
  placardScanMode,
  onPlacardOcrFrame
}: Readonly<BarcodeInputProps>) {
  const globalSettings = useGlobalSettingsState();

  const [barcode, setBarcode] = useState<string>('');

  useEffect(() => {
    if (resetKey) {
      setBarcode('');
    }
  }, [resetKey]);

  const [inputType, setInputType] = useLocalStorage<string | null>({
    key: 'barcodeInputType',
    defaultValue: 'scanner'
  });

  const scanningOptions: SegmentedControlItem[] = useMemo(() => {
    const options: SegmentedControlItem[] = [];

    if (globalSettings.isSet('BARCODE_WEBCAM_SUPPORT', true)) {
      options.push({
        value: 'camera',
        label: (
          <Tooltip label={t`Camera Input`}>
            <IconCamera size={20} aria-label='barcode-input-camera' />
          </Tooltip>
        )
      });
    }

    options.push({
      value: 'scanner',
      label: (
        <Tooltip label={t`Scanner Input`}>
          <IconScan size={20} aria-label='barcode-input-scanner' />
        </Tooltip>
      )
    });

    return options;
  }, [globalSettings]);

  const onScanBarcode = useCallback(
    (barcode: string) => {
      setBarcode(barcode);
      onScan(barcode);
    },
    [onScan]
  );

  const scannerInput = useMemo(() => {
    switch (inputType) {
      case 'camera':
        return (
          <BarcodeCameraInput
            onScan={onScanBarcode}
            onMultiScan={onMultiScan}
            collectWindowMs={collectWindowMs}
            placardScanMode={placardScanMode}
            onPlacardOcrFrame={onPlacardOcrFrame}
          />
        );
      case 'scanner':
      default:
        return (
          <BarcodeKeyboardInput
            onScan={onScanBarcode}
            ariaLabel={ariaLabel}
            autoFocus={autoFocus}
            showSubmitButton={showSubmitButton}
            processing={processing}
          />
        );
    }
  }, [
    ariaLabel,
    autoFocus,
    inputType,
    onMultiScan,
    onScanBarcode,
    processing,
    showSubmitButton,
    onPlacardOcrFrame,
    collectWindowMs,
    placardScanMode
  ]);

  return (
    <Box>
      <Boundary label='BarcodeInput'>
        <LoadingOverlay visible={processing} />
        <Stack gap='xs'>
          <SegmentedControl
            aria-label='barcode-input-type'
            size='xs'
            data={scanningOptions}
            value={inputType || 'scanner'}
            onChange={setInputType}
          />
          <Divider />
          <Card p='sm' withBorder>
            {barcode ? (
              <Alert color='blue' title={t`Barcode Data`} p='xs'>
                {barcode}
              </Alert>
            ) : (
              <Alert color='yellow' title={t`No barcode data`} p='xs'>
                {t`Scan or enter barcode data`}
              </Alert>
            )}
            {error && (
              <Alert color='red' title={t`Error`} p='xs'>
                {error}
              </Alert>
            )}
          </Card>

          <Card p='sm' withBorder>
            {scannerInput}
          </Card>
        </Stack>
      </Boundary>
    </Box>
  );
}
