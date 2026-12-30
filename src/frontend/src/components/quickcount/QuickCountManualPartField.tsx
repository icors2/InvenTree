import { ModelType } from '@lib/enums/ModelType';
import { ApiEndpoints, apiUrl } from '@lib/index';
import type { ApiFormFieldType } from '@lib/types/Forms';
import { t } from '@lingui/core/macro';
import { Box, Group, Stack, Text } from '@mantine/core';
import { useCallback, useMemo, useRef, useState } from 'react';

import { api } from '../../App';
import { postQuickCountBarcode } from '../../hooks/UseQuickCountBarcode';
import { quickCountPartFromPayload } from '../../hooks/quickCountApiPayload';
import { StandaloneField } from '../forms/StandaloneField';
import { QuickCountFieldMissingHint } from './QuickCountFieldMissingHint';
import { QuickCountFieldScanButton } from './QuickCountFieldScanButton';
import { quickCountManualPartShouldOfferUnknownSubmit } from './quickCountManualPartSearch';

export function QuickCountManualPartField({
  partPk,
  partFieldKey,
  unknownPartIpn,
  showMissingFromPlacard,
  onPartTyping,
  onPartResolved,
  onUnknownPartIpn,
  onScanError
}: Readonly<{
  partPk: number | null;
  partFieldKey: number;
  unknownPartIpn: string | null;
  showMissingFromPlacard?: boolean;
  onPartTyping: () => void;
  onPartResolved: (part: unknown) => void;
  onUnknownPartIpn: (ipn: string) => void;
  onScanError: (message: string | undefined) => void;
}>) {
  const [resolving, setResolving] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const resolveBarcode = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text) {
        return;
      }

      setResolving(true);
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
            return;
          }
        }

        if (data.unmatched_part_ipn) {
          onUnknownPartIpn(data.unmatched_part_ipn);
          return;
        }

        onScanError(t`Part not found — check IPN`);
      } finally {
        setResolving(false);
      }
    },
    [onPartResolved, onScanError, onUnknownPartIpn]
  );

  const loadPartFromPk = useCallback(
    async (pk: number) => {
      setResolving(true);
      onScanError(undefined);
      try {
        const rsp = await api.get(apiUrl(ApiEndpoints.part_list, pk));
        const normalized = quickCountPartFromPayload(rsp.data);
        if (normalized) {
          onPartResolved(normalized);
        } else {
          onScanError(t`Part not found — check IPN`);
        }
      } catch {
        onScanError(t`Part not found — check IPN`);
      } finally {
        setResolving(false);
      }
    },
    [onPartResolved, onScanError]
  );

  const partFieldDef: ApiFormFieldType = useMemo(
    () => ({
      field_type: 'related field',
      model: ModelType.part,
      api_url: apiUrl(ApiEndpoints.part_list),
      required: false,
      hideBarcodeButton: true,
      description: t`Search by name or IPN, or type an unknown IPN and press Enter`,
      disabled: resolving,
      onValueChange: (value: number | null) => {
        onPartTyping();
        if (value) {
          void loadPartFromPk(value);
        }
      },
      onSearchSubmit: resolveBarcode,
      formatSearchSubmitOption: (ipn) =>
        t`Use ${ipn} (not in database — flag for review)`,
      shouldOfferSearchSubmit: quickCountManualPartShouldOfferUnknownSubmit
    }),
    [loadPartFromPk, onPartTyping, resolveBarcode, resolving]
  );

  return (
    <Stack gap='xs'>
      <Text size='sm' fw={500}>{t`Part`}</Text>
      {showMissingFromPlacard ? (
        <QuickCountFieldMissingHint>
          {t`Part not read from placard — search or type IPN`}
        </QuickCountFieldMissingHint>
      ) : null}
      {unknownPartIpn && !partPk ? (
        <Text size='xs' c='orange'>
          {t`Unmatched IPN: ${unknownPartIpn} (add only, or pick a part from search)`}
        </Text>
      ) : null}
      <Group align='flex-end' wrap='nowrap' gap='xs'>
        <Box ref={containerRef} style={{ flex: 1 }}>
          <StandaloneField
            key={`qc-manual-part-${partFieldKey}`}
            fieldName='part'
            fieldDefinition={partFieldDef}
            defaultValue={partPk ?? undefined}
            hideLabels
          />
        </Box>
        <QuickCountFieldScanButton
          target='part'
          label={t`Scan part at top camera`}
        />
      </Group>
    </Stack>
  );
}
