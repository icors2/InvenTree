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
  const { requestTargetScan, cameraAvailable, triggerQtyPhotoFallback } =
    useQuickCountScanner();

  return (
    <Tooltip label={label}>
      <ActionIcon
        variant='light'
        aria-label={label}
        onClick={() => {
          if (target === 'qty' && !cameraAvailable) {
            triggerQtyPhotoFallback();
            return;
          }
          requestTargetScan(target);
        }}
      >
        <IconQrcode size={18} />
      </ActionIcon>
    </Tooltip>
  );
}
