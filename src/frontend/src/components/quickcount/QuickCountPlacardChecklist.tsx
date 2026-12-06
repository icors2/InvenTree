import { t } from '@lingui/core/macro';
import { Group, Text } from '@mantine/core';
import { IconAlertTriangle, IconCheck } from '@tabler/icons-react';

function CheckItem({
  label,
  done,
  optionalMissing
}: Readonly<{
  label: string;
  done: boolean;
  optionalMissing?: boolean;
}>) {
  const missingColor = optionalMissing
    ? 'var(--mantine-color-orange-6)'
    : 'var(--mantine-color-orange-6)';
  const Icon = done
    ? IconCheck
    : optionalMissing
      ? IconAlertTriangle
      : IconCheck;

  return (
    <Group gap={4} wrap='nowrap'>
      <Icon
        size={16}
        color={
          done
            ? 'var(--mantine-color-green-6)'
            : optionalMissing
              ? missingColor
              : missingColor
        }
      />
      <Text
        size='sm'
        c={done ? undefined : optionalMissing ? 'orange' : 'orange'}
        fw={done ? 600 : 400}
      >
        {label}
      </Text>
    </Group>
  );
}

export function QuickCountPlacardChecklist({
  hasPart,
  hasLocation,
  hasOrder,
  hasQty,
  optionalOrder = false
}: Readonly<{
  hasPart: boolean;
  hasLocation: boolean;
  hasOrder: boolean;
  hasQty: boolean;
  optionalOrder?: boolean;
}>) {
  return (
    <Group gap='md' wrap='wrap'>
      <CheckItem label={t`Part`} done={hasPart} />
      <CheckItem label={t`Location`} done={hasLocation} />
      <CheckItem
        label={t`MO/SO`}
        done={hasOrder}
        optionalMissing={optionalOrder && !hasOrder}
      />
      <CheckItem label={t`Qty`} done={hasQty} />
    </Group>
  );
}
