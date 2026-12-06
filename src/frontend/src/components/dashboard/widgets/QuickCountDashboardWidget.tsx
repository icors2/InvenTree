import { ModelType } from '@lib/enums/ModelType';
import { t } from '@lingui/core/macro';
import { Button, Stack, Text } from '@mantine/core';
import { IconBarcode } from '@tabler/icons-react';
import { useNavigate } from 'react-router-dom';
import { useUserState } from '../../../states/UserState';
import type { DashboardWidgetProps } from '../DashboardWidget';

function QuickCountWidget() {
  const navigate = useNavigate();

  return (
    <Stack gap='xs'>
      <Text size='sm' c='dimmed'>
        {t`Scan parts, locations, and order barcodes on one screen.`}
      </Text>
      <Button
        leftSection={<IconBarcode size={18} />}
        onClick={() => navigate('/stock/quick-count')}
      >
        {t`Open Quick Count`}
      </Button>
    </Stack>
  );
}

export default function QuickCountDashboardWidget(): DashboardWidgetProps | null {
  const user = useUserState();

  if (
    !user.hasViewPermission(ModelType.part) ||
    !user.hasViewPermission(ModelType.stockitem) ||
    !user.hasViewPermission(ModelType.stocklocation)
  ) {
    return null;
  }

  return {
    label: 'quick-count',
    title: t`Quick Count`,
    description: t`Shop floor part scanner for cycle counts`,
    minWidth: 3,
    minHeight: 2,
    icon: 'barcode',
    render: () => <QuickCountWidget />
  };
}
