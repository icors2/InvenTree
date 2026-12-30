import { Group, Text } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';

export function QuickCountFieldMissingHint({
  children
}: Readonly<{ children: string }>) {
  return (
    <Group gap={6} wrap='nowrap' align='flex-start'>
      <IconAlertTriangle
        size={16}
        color='var(--mantine-color-orange-6)'
        style={{ flexShrink: 0, marginTop: 2 }}
      />
      <Text size='sm' c='orange'>
        {children}
      </Text>
    </Group>
  );
}
