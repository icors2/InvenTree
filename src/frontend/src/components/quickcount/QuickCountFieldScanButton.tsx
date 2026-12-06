import { ActionIcon, Tooltip } from '@mantine/core';
import { IconQrcode } from '@tabler/icons-react';

import type { QuickCountScanTarget } from './QuickCountScannerContext';
import { useQuickCountScanner } from './QuickCountScannerContext';

export function QuickCountFieldScanButton({
  target,
  label
}: Readonly<{
  target: QuickCountScanTarget;
  label: string;
}>) {
  const { requestFieldSnap } = useQuickCountScanner();

  return (
    <Tooltip label={label}>
      <ActionIcon
        type='button'
        variant='light'
        aria-label={label}
        onClick={() => {
          requestFieldSnap(target);
        }}
      >
        <IconQrcode size={18} />
      </ActionIcon>
    </Tooltip>
  );
}
