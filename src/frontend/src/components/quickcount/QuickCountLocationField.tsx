import { t } from '@lingui/core/macro';
import { Box, Group, Stack, Text } from '@mantine/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ModelType } from '@lib/enums/ModelType';
import { ApiEndpoints, apiUrl } from '@lib/index';
import type { ApiFormFieldType } from '@lib/types/Forms';
import { postQuickCountBarcode } from '../../hooks/UseQuickCountBarcode';
import { ScanButton } from '../buttons/ScanButton';
import { StandaloneField } from '../forms/StandaloneField';

export function QuickCountLocationField({
  locationPk,
  locationFieldKey,
  onLocationResolved,
  onLocationScanError
}: Readonly<{
  locationPk: number | null;
  locationFieldKey: number;
  onLocationResolved: (pk: number) => void;
  onLocationScanError: (message: string | undefined) => void;
}>) {
  const [locScanning, setLocScanning] = useState(false);
  const locationContainerRef = useRef<HTMLDivElement>(null);

  const resolveLocationBarcode = useCallback(
    async (barcode: string) => {
      const text = barcode.trim();
      if (!text) {
        return;
      }

      setLocScanning(true);
      onLocationScanError(undefined);

      try {
        const data = await postQuickCountBarcode(text);

        if (data.error) {
          onLocationScanError(data.error);
          return;
        }

        const pk = data.stocklocation?.pk;
        if (pk) {
          onLocationResolved(pk);
          return;
        }

        onLocationScanError(t`Location not found`);
      } finally {
        setLocScanning(false);
      }
    },
    [onLocationResolved, onLocationScanError]
  );

  const locationFieldDef: ApiFormFieldType = useMemo(
    () => ({
      field_type: 'related field',
      model: ModelType.stocklocation,
      api_url: apiUrl(ApiEndpoints.stock_location_list),
      required: true,
      hideBarcodeButton: true,
      description: t`Scan the location label (or type code and press Enter)`,
      disabled: locScanning,
      filters: {
        structural: false
      },
      onValueChange: (value: number | null) => {
        if (value) {
          onLocationResolved(value);
          onLocationScanError(undefined);
        }
      },
      onSearchSubmit: resolveLocationBarcode
    }),
    [
      locScanning,
      onLocationResolved,
      onLocationScanError,
      resolveLocationBarcode
    ]
  );

  useEffect(() => {
    const input = locationContainerRef.current?.querySelector('input');
    input?.focus();
  }, [locationFieldKey]);

  return (
    <Stack gap='xs'>
      <Text size='sm' fw={500}>{t`Stock location`}</Text>
      <Group align='flex-end' wrap='nowrap' gap='xs'>
        <Box ref={locationContainerRef} style={{ flex: 1 }}>
          <StandaloneField
            key={`qc-location-${locationFieldKey}`}
            fieldName='location'
            fieldDefinition={locationFieldDef}
            defaultValue={locationPk ?? undefined}
            hideLabels
          />
        </Box>
        <ScanButton
          modelType={ModelType.stocklocation}
          title={t`Scan location barcode`}
          placardScanMode
          collectWindowMs={1250}
          callback={async (_barcode, data) => {
            const pk = data?.stocklocation?.pk;
            if (!pk) {
              return {
                error: t`Location not found`
              };
            }
            onLocationResolved(pk);
            onLocationScanError(undefined);
            return { success: t`Location selected` };
          }}
        />
      </Group>
    </Stack>
  );
}
