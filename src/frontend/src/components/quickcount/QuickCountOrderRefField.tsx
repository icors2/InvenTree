import { t } from '@lingui/core/macro';
import { Group, Stack, Text, TextInput } from '@mantine/core';
import { type RefObject, useCallback, useState } from 'react';

import { extractOrderRefFromScan } from '@lib/functions/shopFloorBarcode';
import { postQuickCountBarcode } from '../../hooks/UseQuickCountBarcode';
import { handleBarcodeWedgeKeyDown } from '../barcodes/barcodeWedgeKeyDown';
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

  const resolveOrderBarcode = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text) {
        return;
      }

      setOrderScanning(true);
      setOrderScanError(undefined);

      try {
        const local = extractOrderRefFromScan(text);
        if (local) {
          onOrderResolved(local);
          return;
        }

        const data = await postQuickCountBarcode(text);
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
    },
    [onOrderResolved]
  );

  return (
    <Stack gap='xs'>
      <Text size='sm' fw={500}>{t`MO/SO Number`}</Text>
      <Group align='flex-end' wrap='nowrap' gap='xs'>
        <TextInput
          ref={orderInputRef}
          style={{ flex: 1 }}
          aria-label='quick-count-order-input'
          description={t`Scan order barcode (FAB… / FIT…) or type and press Enter`}
          placeholder={t`Order number`}
          value={orderRef}
          disabled={orderScanning}
          onChange={(event) => onOrderRefChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            handleBarcodeWedgeKeyDown(
              event,
              orderRef,
              onOrderRefChange,
              (submitted) => {
                void resolveOrderBarcode(submitted);
              }
            );
          }}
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
      {orderScanError && (
        <Text size='sm' c='red'>
          {orderScanError}
        </Text>
      )}
    </Stack>
  );
}
