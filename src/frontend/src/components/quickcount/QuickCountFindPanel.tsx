import { sanitizeScannedBarcode } from '@lib/functions/shopFloorBarcode';
import { ApiEndpoints, apiUrl } from '@lib/index';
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
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../App';

import {
  type QuickCountFindResponse,
  type QuickCountFindResultRow,
  type QuickCountFindSearchType,
  postQuickCountFind
} from '../../hooks/UseQuickCountFind';
import type { ReadPlacardResult } from '../../hooks/UseQuickCountReadPlacard';
import { useQuickCountScanRouter } from '../../hooks/UseQuickCountScanRouter';
import type { QuickCountPart } from '../../hooks/UseQuickCountStock';
import { quickCountPartFromPayload } from '../../hooks/quickCountApiPayload';
import { QuickCountFieldScanButton } from './QuickCountFieldScanButton';
import type { QuickCountScanTarget } from './QuickCountScannerContext';
import { QuickCountSharedScanner } from './QuickCountSharedScanner';

export type QuickCountFindHandoff = {
  part: QuickCountPart;
  locationPk: number;
  locationName: string;
  locationPath: string;
  orderRef: string;
  systemQuantity: number;
};

function scanTargetForSearchType(
  searchType: QuickCountFindSearchType
): QuickCountScanTarget {
  if (searchType === 'part') {
    return 'part';
  }
  if (searchType === 'order') {
    return 'order';
  }
  return 'location';
}

function errorMessage(
  data: QuickCountFindResponse | null,
  searchType: QuickCountFindSearchType
): string | undefined {
  if (!data?.error) {
    return undefined;
  }
  switch (data.error) {
    case 'part_not_found':
      return t`No part uses this IPN in InvenTree.`;
    case 'no_stock':
      if (searchType === 'part') {
        return t`Part found, but there is no in-stock quantity on hand.`;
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
  const [scanError, setScanError] = useState<string | undefined>();
  const [scanning, setScanning] = useState(false);
  const [placardClearKey] = useState(0);

  const runSearch = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed) {
        setScanError(t`Type or scan a value to search.`);
        setResponse(null);
        return;
      }
      setLoading(true);
      setScanError(undefined);
      try {
        const data = await postQuickCountFind(searchType, trimmed);
        setQuery(trimmed);
        setResponse(data);
      } catch {
        setScanError(t`Find search failed. Try again.`);
        setResponse(null);
      } finally {
        setLoading(false);
      }
    },
    [searchType]
  );

  const applyQueryFromScan = useCallback(
    (value: string) => {
      const trimmed = sanitizeScannedBarcode(value);
      if (!trimmed) {
        return;
      }
      setQuery(trimmed);
      void runSearch(trimmed);
    },
    [runSearch]
  );

  const { routeBarcodesForTarget } = useQuickCountScanRouter({
    setOrderRef: (value) => {
      const resolved = typeof value === 'function' ? value('') : value;
      if (resolved.trim()) {
        applyQueryFromScan(resolved);
      }
    },
    applyPartFromApi: (payload) => {
      const part = quickCountPartFromPayload(payload);
      if (part?.IPN) {
        applyQueryFromScan(part.IPN);
      }
    },
    applyLocationPk: (pk) => {
      void (async () => {
        try {
          const rsp = await api.get(
            apiUrl(ApiEndpoints.stock_location_list, pk)
          );
          const name = rsp.data?.name;
          if (typeof name === 'string') {
            applyQueryFromScan(name);
          }
        } catch {
          applyQueryFromScan(String(pk));
        }
      })();
    },
    setScanError: (msg) => {
      if (msg) {
        setScanError(msg);
      }
    },
    setUnknownPartIpn: (ipn) => {
      if (ipn) {
        applyQueryFromScan(ipn);
      }
    },
    focusQuantity: () => {}
  });

  const onWedgeScan = useCallback(
    (raw: string) => {
      const barcode = sanitizeScannedBarcode(raw);
      if (!barcode) {
        return;
      }
      setScanning(true);
      void (async () => {
        try {
          const matched = await routeBarcodesForTarget(
            [barcode],
            scanTargetForSearchType(searchType)
          );
          if (!matched) {
            setScanError(
              t`This scan did not match the selected search type. Check the type and try again.`
            );
          }
        } finally {
          setScanning(false);
        }
      })();
    },
    [routeBarcodesForTarget, searchType]
  );

  const onPlacardResult = useCallback(
    (result: ReadPlacardResult, target: QuickCountScanTarget) => {
      const expected = scanTargetForSearchType(searchType);
      if (target !== expected && target !== 'placard') {
        return;
      }
      if (searchType === 'part') {
        if (result.part) {
          const part = quickCountPartFromPayload(result.part);
          if (part?.IPN) {
            applyQueryFromScan(part.IPN);
            return;
          }
        }
        if (result.unmatched_part_ipn) {
          applyQueryFromScan(result.unmatched_part_ipn);
          return;
        }
      }
      if (searchType === 'location' && result.stocklocation?.name) {
        applyQueryFromScan(result.stocklocation.name);
        return;
      }
      if (searchType === 'order' && result.order_ref) {
        applyQueryFromScan(result.order_ref);
        return;
      }
      setScanError(
        t`This placard did not provide a value for the selected search type.`
      );
    },
    [applyQueryFromScan, searchType]
  );

  useEffect(() => {
    setResponse(null);
    setScanError(undefined);
  }, [searchType]);

  const statusMessage = scanError ?? errorMessage(response, searchType);

  return (
    <Stack gap='md' maw={640}>
      <QuickCountSharedScanner
        processing={scanning || loading}
        scanError={scanError}
        placardClearKey={placardClearKey}
        hasPart={false}
        hasLocation={false}
        hasOrder={false}
        hasQty={false}
        onPlacardResult={onPlacardResult}
        onWedgeScan={onWedgeScan}
      />

      <Text c='dimmed' size='sm'>
        <Trans>
          Search in-stock bins by part number, MO/SO, or location. Tap a row to
          open Quick Count for that bin.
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
          rightSection={
            <QuickCountFieldScanButton
              target={scanTargetForSearchType(searchType)}
              label={t`Field scan`}
            />
          }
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
            {searchType !== 'part' && (
              <Text size='sm'>
                {row.part_ipn} — {row.part_name}
              </Text>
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
