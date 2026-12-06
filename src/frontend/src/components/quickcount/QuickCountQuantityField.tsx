import { t } from '@lingui/core/macro';
import { Button, Group, NumberInput, Stack } from '@mantine/core';
import { IconCamera } from '@tabler/icons-react';
import { type RefObject, useRef } from 'react';

export function QuickCountQuantityField({
  quantity,
  quantityInputRef,
  quantityOcrHighlight,
  onQuantityChange,
  onPhotoSelected
}: Readonly<{
  quantity: number | '';
  quantityInputRef: RefObject<HTMLInputElement | null>;
  quantityOcrHighlight: boolean;
  onQuantityChange: (value: number | '') => void;
  onPhotoSelected: (file: File) => void;
}>) {
  const fileInputRef = useRef<HTMLInputElement>(null);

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
        <Button
          variant='light'
          leftSection={<IconCamera size={18} />}
          onClick={() => fileInputRef.current?.click()}
        >
          {t`Read qty from photo`}
        </Button>
        <input
          ref={fileInputRef}
          type='file'
          accept='image/jpeg,image/png,image/*'
          capture='environment'
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) {
              onPhotoSelected(file);
            }
            event.currentTarget.value = '';
          }}
        />
      </Group>
    </Stack>
  );
}
