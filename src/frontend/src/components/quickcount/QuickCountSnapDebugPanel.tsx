import { t } from '@lingui/core/macro';
import { Card, Code, Stack, Text } from '@mantine/core';

import {
  isSnapDebugPanelEnabled,
  useSnapDebugLines
} from './quickCountSnapDebug';

export function QuickCountSnapDebugPanel() {
  const lines = useSnapDebugLines();

  if (!isSnapDebugPanelEnabled()) {
    return null;
  }

  return (
    <Card withBorder p='xs' bg='dark.8'>
      <Stack gap={4}>
        <Text size='xs' fw={600}>
          {t`Snap debug (?debug=1)`}
        </Text>
        {lines.length === 0 && (
          <Text size='xs' c='dimmed'>
            {t`No capture events yet`}
          </Text>
        )}
        {lines
          .slice()
          .reverse()
          .map((line) => (
            <Code key={`${line.at}-${line.message}`} block fz='xs'>
              {line.at} {line.message}
              {line.detail ? ` ${line.detail}` : ''}
            </Code>
          ))}
      </Stack>
    </Card>
  );
}
