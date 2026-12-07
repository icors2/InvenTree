import { UserRoles } from '@lib/index';
import { Trans } from '@lingui/react/macro';
import { Anchor, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../App';
import { useUserState } from '../../states/UserState';

const PENDING_PARTS_URL = '/plugin/shopfloorbarcode/pending-parts/';

type PendingPartsInfo = {
  pending_parts_url?: string;
  category_name?: string;
};

export function QuickCountPendingPartsAdminHint() {
  const user = useUserState();
  const [info, setInfo] = useState<PendingPartsInfo | null>(null);

  const canReview =
    user.hasChangeRole(UserRoles.part) || user.isStaff() || user.isSuperuser();

  useEffect(() => {
    if (!canReview) {
      return;
    }
    void (async () => {
      try {
        const response = await api.get(PENDING_PARTS_URL);
        setInfo(response.data ?? null);
      } catch {
        setInfo(null);
      }
    })();
  }, [canReview]);

  if (!canReview || !info?.pending_parts_url) {
    return null;
  }

  return (
    <Text size='sm' c='dimmed'>
      <Trans>
        Administrators:{' '}
        <Anchor component={Link} to={info.pending_parts_url}>
          review parts awaiting Quick Count approval
        </Anchor>
        {info.category_name ? ` (${info.category_name})` : ''}.
      </Trans>
    </Text>
  );
}
