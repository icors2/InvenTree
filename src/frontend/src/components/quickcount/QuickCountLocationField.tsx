import { t } from '@lingui/core/macro';
import { Box, Group, Stack, Text } from '@mantine/core';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ModelType } from '@lib/enums/ModelType';
import { ApiEndpoints, apiUrl } from '@lib/index';
import type { ApiFormFieldType } from '@lib/types/Forms';
import { postQuickCountBarcode } from '../../hooks/UseQuickCountBarcode';
import BarcodeKeyboardInput from '../barcodes/BarcodeKeyboardInput';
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
  const wedgeContainerRef = useRef<HTMLDivElement>(null);

  const locationFieldDef: ApiFormFieldType = useMemo(
    () => ({
      field_type: 'related field',
      model: ModelType.stocklocation,
      api_url: apiUrl(ApiEndpoints.stock_location_list),
      required: true,
      filters: {
        structural: false
      },
      onValueChange: (value: number | null) => {
        if (value) {
          onLocationResolved(value);
          onLocationScanError(undefined);
        }
      }
    }),
    [onLocationResolved, onLocationScanError]
  );

  const resolveLocationBarcode = async (barcode: string) => {
    setLocScanning(true);
    onLocationScanError(undefined);

    try {
      const data = await postQuickCountBarcode(barcode);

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
  };

  useEffect(() => {
    const input = wedgeContainerRef.current?.querySelector('input');
    input?.focus();
  }, [locationFieldKey]);

  return (
    <Stack gap='xs'>
      <Text size='sm' fw={500}>{t`Stock location`}</Text>
      <Group align='flex-end' wrap='nowrap' gap='xs'>
        <Box style={{ flex: 1 }}>
          <StandaloneField
            key={`qc-location-${locationFieldKey}`}
            fieldName='location'
            fieldDefinition={locationFieldDef}
            defaultValue={locationPk ?? undefined}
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
      <Text size='xs' c='dimmed'>
        {t`Scan the location label (or type code and press Enter)`}
      </Text>
      <Box ref={wedgeContainerRef}>
        <BarcodeKeyboardInput
          onScan={resolveLocationBarcode}
          processing={locScanning}
          actionText={t`Set location`}
          ariaLabel='quick-count-location-scan-input'
          autoFocus={false}
          showSubmitButton={false}
        />
      </Box>
    </Stack>
  );
}
