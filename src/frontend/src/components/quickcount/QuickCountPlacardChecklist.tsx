import { t } from '@lingui/core/macro';
import { Group, Text } from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';

function CheckItem({
  label,
  done
}: Readonly<{ label: string; done: boolean }>) {
  return (
    <Group gap={4} wrap='nowrap'>
      <IconCheck
        size={16}
        color={
          done ? 'var(--mantine-color-green-6)' : 'var(--mantine-color-gray-5)'
        }
      />
      <Text size='sm' c={done ? undefined : 'dimmed'} fw={done ? 600 : 400}>
        {label}
      </Text>
    </Group>
  );
}

export function QuickCountPlacardChecklist({
  hasPart,
  hasLocation,
  hasOrder,
  hasQty
}: Readonly<{
  hasPart: boolean;
  hasLocation: boolean;
  hasOrder: boolean;
  hasQty: boolean;
}>) {
  return (
    <Group gap='md' wrap='wrap'>
      <CheckItem label={t`Part`} done={hasPart} />
      <CheckItem label={t`Location`} done={hasLocation} />
      <CheckItem label={t`MO/SO`} done={hasOrder} />
      <CheckItem label={t`Qty`} done={hasQty} />
    </Group>
  );
}
