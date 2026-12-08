import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  Alert,
  Badge,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  UnstyledButton
} from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  type QuickCountFindResponse,
  type QuickCountFindResultRow,
  type QuickCountFindSearchType,
  postQuickCountFind
} from '../../hooks/UseQuickCountFind';
import type { QuickCountPart } from '../../hooks/UseQuickCountStock';
import { quickCountPartPrimaryLabel } from './quickCountPartDisplay';

export type QuickCountFindHandoff = {
  part: QuickCountPart;
  locationPk: number;
  locationName: string;
  locationPath: string;
  orderRef: string;
  systemQuantity: number;
};

function errorMessage(
  data: QuickCountFindResponse | null,
  searchType: QuickCountFindSearchType
): string | undefined {
  if (!data?.error) {
    return undefined;
  }
  switch (data.error) {
    case 'part_not_found':
      return t`No matching parts found for this search.`;
    case 'no_stock':
      if (searchType === 'part') {
        return t`Matching parts exist, but none have in-stock quantity on hand.`;
      }
      if (searchType === 'order') {
        return t`No in-stock items are tagged with this MO/SO.`;
      }
      return t`This location has no in-stock items.`;
    case 'location_not_found':
      return t`No stock location matches this name.`;
    case 'location_ambiguous':
      return (
        data.location_ambiguous_message ??
        t`Multiple locations match this name. Use the exact name from InvenTree.`
      );
    case 'location_structural':
      return t`This is a parent location and does not hold stock directly.`;
    default:
      return undefined;
  }
}

function partFromRow(row: QuickCountFindResultRow): QuickCountPart {
  return {
    pk: row.part_pk,
    name: row.part_name,
    IPN: row.part_ipn
  };
}

export function QuickCountFindPanel({
  onSelectRow
}: Readonly<{
  onSelectRow: (handoff: QuickCountFindHandoff) => void;
}>) {
  const [searchType, setSearchType] =
    useState<QuickCountFindSearchType>('part');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<QuickCountFindResponse | null>(null);
  const [searchError, setSearchError] = useState<string | undefined>();

  const runSearch = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed) {
        setSearchError(t`Type a value to search.`);
        setResponse(null);
        return;
      }
      setLoading(true);
      setSearchError(undefined);
      try {
        const data = await postQuickCountFind(searchType, trimmed);
        setQuery(trimmed);
        setResponse(data);
      } catch {
        setSearchError(t`Find search failed. Try again.`);
        setResponse(null);
      } finally {
        setLoading(false);
      }
    },
    [searchType]
  );

  useEffect(() => {
    setResponse(null);
    setSearchError(undefined);
  }, [searchType]);

  const statusMessage = searchError ?? errorMessage(response, searchType);

  const distinctPartCount = useMemo(() => {
    if (!response?.results.length) {
      return 0;
    }
    return new Set(response.results.map((row) => row.part_pk)).size;
  }, [response?.results]);

  const showPartOnRows = searchType !== 'part' || distinctPartCount > 1;

  return (
    <Stack gap='md' maw={640}>
      <Text c='dimmed' size='sm'>
        <Trans>
          Type to search in-stock bins by part number, MO/SO, or location. Tap a
          row to open Quick Count for that bin.
        </Trans>
      </Text>

      <SegmentedControl
        fullWidth
        value={searchType}
        onChange={(value) => setSearchType(value as QuickCountFindSearchType)}
        data={[
          { label: t`Part number`, value: 'part' },
          { label: t`MO/SO`, value: 'order' },
          { label: t`Location`, value: 'location' }
        ]}
      />

      <Group align='flex-end' wrap='nowrap'>
        <TextInput
          style={{ flex: 1 }}
          label={
            searchType === 'part'
              ? t`Part IPN`
              : searchType === 'order'
                ? t`MO/SO`
                : t`Location name`
          }
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void runSearch(query);
            }
          }}
        />
        <Button
          type='button'
          leftSection={<IconSearch size={18} />}
          loading={loading}
          onClick={() => void runSearch(query)}
        >
          <Trans>Search</Trans>
        </Button>
      </Group>

      {statusMessage && (
        <Alert
          color={response?.results.length ? 'blue' : 'orange'}
          variant='light'
        >
          {statusMessage}
        </Alert>
      )}

      {response?.truncated && (
        <Alert color='yellow' variant='light'>
          <Trans>
            Showing the first 200 matches. Narrow your search if needed.
          </Trans>
        </Alert>
      )}

      {response?.results.map((row) => (
        <UnstyledButton
          key={`${row.location_pk}-${row.part_pk}-${row.order_ref ?? 'none'}`}
          type='button'
          onClick={() =>
            onSelectRow({
              part: partFromRow(row),
              locationPk: row.location_pk,
              locationName: row.location_name,
              locationPath: row.location_path,
              orderRef: row.order_ref ?? '',
              systemQuantity: row.quantity
            })
          }
          style={{ textAlign: 'left' }}
        >
          <Stack
            gap={6}
            p='md'
            style={{
              border: '1px solid var(--mantine-color-default-border)',
              borderRadius: 'var(--mantine-radius-md)'
            }}
          >
            <Group justify='space-between' wrap='nowrap'>
              <Text fw={600} size='sm'>
                {row.location_name}
              </Text>
              <Text fw={600} size='sm'>
                {row.quantity}
              </Text>
            </Group>
            {row.location_path && row.location_path !== row.location_name && (
              <Text size='xs' c='dimmed'>
                {row.location_path}
              </Text>
            )}
            {showPartOnRows && (
              <Stack gap={2}>
                <Text size='sm' fw={searchType === 'part' ? 600 : undefined}>
                  {quickCountPartPrimaryLabel(row.part_ipn, row.part_name)}
                </Text>
                {row.part_description?.trim() ? (
                  <Text size='sm' c='dimmed' lineClamp={1}>
                    {row.part_description}
                  </Text>
                ) : null}
              </Stack>
            )}
            <Text size='sm' c='dimmed'>
              {row.order_ref ? row.order_ref : <Trans>No MO/SO</Trans>}
            </Text>
            <Group gap={6}>
              {row.part_pending && (
                <Badge size='sm' color='blue' variant='light'>
                  <Trans>Pending review</Trans>
                </Badge>
              )}
              {row.mock && (
                <Badge size='sm' color='gray' variant='light'>
                  <Trans>Mock</Trans>
                </Badge>
              )}
            </Group>
          </Stack>
        </UnstyledButton>
      ))}
    </Stack>
  );
}
