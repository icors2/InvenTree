import { t } from '@lingui/core/macro';
import { Group, Stack, Text, TextInput } from '@mantine/core';
import { useCallback, useState } from 'react';

import { postQuickCountBarcode } from '../../hooks/UseQuickCountBarcode';
import { quickCountPartFromPayload } from '../../hooks/quickCountApiPayload';
import { handleBarcodeWedgeKeyDown } from '../barcodes/barcodeWedgeKeyDown';
import { QuickCountFieldMissingHint } from './QuickCountFieldMissingHint';
import { QuickCountFieldScanButton } from './QuickCountFieldScanButton';

export function QuickCountPartField({
  displayValue,
  showMissingFromPlacard,
  onTyping,
  onPartResolved,
  onUnknownPartIpn,
  onScanError
}: Readonly<{
  displayValue: string;
  showMissingFromPlacard: boolean;
  onTyping: () => void;
  onPartResolved: (part: unknown) => void;
  onUnknownPartIpn: (ipn: string) => void;
  onScanError: (message: string | undefined) => void;
}>) {
  const [draft, setDraft] = useState('');
  const [scanning, setScanning] = useState(false);

  const inputValue = displayValue.trim() ? displayValue : draft;

  const resolvePart = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text) {
        return;
      }

      setScanning(true);
      onScanError(undefined);

      try {
        const data = await postQuickCountBarcode(text);
        if (data.error) {
          onScanError(data.error);
          return;
        }

        if (data.part) {
          const normalized = quickCountPartFromPayload(data.part);
          if (normalized) {
            onPartResolved(normalized);
            setDraft('');
            return;
          }
        }

        if (data.unmatched_part_ipn) {
          onUnknownPartIpn(data.unmatched_part_ipn);
          setDraft('');
          return;
        }

        onScanError(t`Part not found — check IPN`);
      } finally {
        setScanning(false);
      }
    },
    [onPartResolved, onScanError, onUnknownPartIpn]
  );

  return (
    <Stack gap='xs'>
      <Text size='sm' fw={500}>{t`Part (IPN)`}</Text>
      {showMissingFromPlacard && (
        <QuickCountFieldMissingHint>
          {t`Part not read from placard — type or scan IPN`}
        </QuickCountFieldMissingHint>
      )}
      <Group align='flex-end' wrap='nowrap' gap='xs'>
        <TextInput
          style={{ flex: 1 }}
          aria-label='quick-count-part-input'
          description={t`No placard? Type part IPN and press Enter`}
          placeholder={t`Part number / IPN`}
          value={inputValue}
          disabled={scanning}
          onChange={(event) => {
            onTyping();
            setDraft(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            handleBarcodeWedgeKeyDown(
              event,
              inputValue,
              (value) => {
                onTyping();
                setDraft(value);
              },
              (submitted) => {
                void resolvePart(submitted);
              }
            );
          }}
        />
        <QuickCountFieldScanButton
          target='part'
          label={t`Scan part at top camera`}
        />
      </Group>
    </Stack>
  );
}
