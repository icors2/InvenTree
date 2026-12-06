import { t } from '@lingui/core/macro';
import { Group, NumberInput, Stack } from '@mantine/core';
import type { RefObject } from 'react';

import { QuickCountFieldScanButton } from './QuickCountFieldScanButton';

export function QuickCountQuantityField({
  quantity,
  quantityInputRef,
  quantityOcrHighlight,
  onQuantityChange
}: Readonly<{
  quantity: number | '';
  quantityInputRef: RefObject<HTMLInputElement | null>;
  quantityOcrHighlight: boolean;
  onQuantityChange: (value: number | '') => void;
}>) {
  return (
    <Stack gap='xs'>
      <Group align='flex-end' wrap='nowrap' gap='xs'>
        <NumberInput
          ref={quantityInputRef}
          style={{ flex: 1 }}
          label={t`Quantity`}
          description={t`Confirm quantity before adding or subtracting stock`}
          min={0}
          decimalScale={5}
          value={quantity}
          styles={
            quantityOcrHighlight
              ? {
                  input: {
                    borderColor: 'var(--mantine-color-yellow-6)',
                    backgroundColor: 'var(--mantine-color-yellow-0)'
                  }
                }
              : undefined
          }
          onChange={(value) => {
            if (value === '' || value === undefined) {
              onQuantityChange('');
              return;
            }
            onQuantityChange(typeof value === 'number' ? value : Number(value));
          }}
        />
        <QuickCountFieldScanButton
          target='qty'
          label={t`Read quantity at top camera`}
        />
      </Group>
    </Stack>
  );
}
