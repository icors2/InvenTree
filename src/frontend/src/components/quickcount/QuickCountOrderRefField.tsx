import { t } from '@lingui/core/macro';
import { Box, Group, Stack, Text, TextInput } from '@mantine/core';
import { type RefObject, useRef, useState } from 'react';

import { extractOrderRefFromScan } from '@lib/functions/shopFloorBarcode';
import { postQuickCountBarcode } from '../../hooks/UseQuickCountBarcode';
import BarcodeKeyboardInput from '../barcodes/BarcodeKeyboardInput';
import { ScanButton } from '../buttons/ScanButton';

export function QuickCountOrderRefField({
  orderRef,
  onOrderRefChange,
  onOrderResolved,
  orderInputRef
}: Readonly<{
  orderRef: string;
  onOrderRefChange: (value: string) => void;
  onOrderResolved: (value: string) => void;
  orderInputRef: RefObject<HTMLInputElement | null>;
}>) {
  const [orderScanning, setOrderScanning] = useState(false);
  const [orderScanError, setOrderScanError] = useState<string | undefined>();
  const wedgeRef = useRef<HTMLDivElement>(null);

  const resolveOrderBarcode = async (raw: string) => {
    setOrderScanning(true);
    setOrderScanError(undefined);

    try {
      const local = extractOrderRefFromScan(raw);
      if (local) {
        onOrderResolved(local);
        return;
      }

      const data = await postQuickCountBarcode(raw);
      if (data.order_ref) {
        const normalized =
          extractOrderRefFromScan(data.order_ref) ?? data.order_ref;
        onOrderResolved(normalized);
        return;
      }

      setOrderScanError(t`Not an order barcode`);
    } finally {
      setOrderScanning(false);
    }
  };

  return (
    <Stack gap='xs'>
      <Text size='sm' fw={500}>{t`MO/SO Number`}</Text>
      <Group align='flex-end' wrap='nowrap' gap='xs'>
        <TextInput
          ref={orderInputRef}
          style={{ flex: 1 }}
          description={t`Full order barcode from the placard`}
          value={orderRef}
          onChange={(event) => onOrderRefChange(event.currentTarget.value)}
        />
        <ScanButton
          title={t`Scan order barcode`}
          placardScanMode
          collectWindowMs={1250}
          callback={async (barcode, data) => {
            const local = extractOrderRefFromScan(barcode);
            if (local) {
              onOrderResolved(local);
              setOrderScanError(undefined);
              return { success: t`Order number set` };
            }
            if (data?.order_ref) {
              const normalized =
                extractOrderRefFromScan(data.order_ref) ?? data.order_ref;
              onOrderResolved(normalized);
              setOrderScanError(undefined);
              return { success: t`Order number set` };
            }
            return { error: t`Not an order barcode` };
          }}
        />
      </Group>
      <Text size='xs' c='dimmed'>
        {t`Scan order barcode (FAB… / FIT…) or type manually`}
      </Text>
      <Box ref={wedgeRef}>
        <BarcodeKeyboardInput
          onScan={resolveOrderBarcode}
          processing={orderScanning}
          actionText={t`Set order`}
          ariaLabel='quick-count-order-scan-input'
          autoFocus={false}
          showSubmitButton={false}
        />
      </Box>
      {orderScanError && (
        <Text size='sm' c='red'>
          {orderScanError}
        </Text>
      )}
    </Stack>
  );
}
