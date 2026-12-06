import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Card,
  Group,
  NumberInput,
  Stack,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { IconMinus, IconPackage, IconPlus } from '@tabler/icons-react';
import { useCallback, useMemo, useRef, useState } from 'react';

import { StylishText } from '@lib/components/StylishText';
import { getDetailUrl } from '@lib/functions/Navigation';
import {
  classifyShopFloorScan,
  normalizeBarcode,
  preferLongerOrderRef
} from '@lib/functions/shopFloorBarcode';
import { ApiEndpoints, ModelType, UserRoles, apiUrl } from '@lib/index';
import { hideNotification, showNotification } from '@mantine/notifications';
import { useNavigate } from 'react-router-dom';
import { api } from '../../App';
import { BarcodeInput } from '../../components/barcodes/BarcodeInput';
import { StandaloneField } from '../../components/forms/StandaloneField';
import { Thumbnail } from '../../components/images/Thumbnail';
import PageTitle from '../../components/nav/PageTitle';
import { showApiErrorMessage } from '../../functions/notifications';
import {
  type QuickCountPart,
  quickCountAddStock,
  quickCountSubtractStock
} from '../../hooks/UseQuickCountStock';
import { useUserState } from '../../states/UserState';

export default function QuickCount() {
  const user = useUserState();
  const navigate = useNavigate();

  const canUsePage = useMemo(
    () =>
      user.hasViewPermission(ModelType.part) &&
      user.hasViewPermission(ModelType.stocklocation) &&
      user.hasViewPermission(ModelType.stockitem),
    [user]
  );

  const canAdjustStock = useMemo(
    () => user.hasChangeRole(UserRoles.stock),
    [user]
  );

  const canCreateStock = useMemo(
    () =>
      user.hasAddRole(UserRoles.stock) || user.hasChangeRole(UserRoles.stock),
    [user]
  );

  const [part, setPart] = useState<QuickCountPart | null>(null);
  const [locationPk, setLocationPk] = useLocalStorage<number | null>({
    key: 'quick-count-last-location',
    defaultValue: null
  });
  const [orderRef, setOrderRef] = useState('');
  const [quantity, setQuantity] = useState<number | ''>(1);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | undefined>();
  const [committing, setCommitting] = useState(false);
  const [scanResetKey, setScanResetKey] = useState(0);

  const orderRefInputRef = useRef<HTMLInputElement>(null);
  const quantityInputRef = useRef<HTMLInputElement>(null);

  const focusOrderRef = useCallback(() => {
    window.setTimeout(() => orderRefInputRef.current?.focus(), 50);
  }, []);

  const focusQuantity = useCallback(() => {
    window.setTimeout(() => quantityInputRef.current?.focus(), 50);
  }, []);

  const locationFieldDef = useMemo(
    () => ({
      field_type: 'related field' as const,
      model: ModelType.stocklocation,
      api_url: apiUrl(ApiEndpoints.stock_location_list),
      required: true,
      filters: {
        structural: false
      },
      onValueChange: (value: number | null) => {
        if (value) {
          setLocationPk(value);
          focusOrderRef();
        }
      }
    }),
    [focusOrderRef, setLocationPk]
  );

  const applyOrderRef = useCallback(
    (value: string) => {
      setOrderRef((current) => preferLongerOrderRef(current, value));
      focusOrderRef();
    },
    [focusOrderRef]
  );

  const applyPartFromApi = useCallback(
    (partPayload: QuickCountPart) => {
      setPart({
        pk: partPayload.pk,
        name: partPayload.name,
        IPN: partPayload.IPN,
        thumbnail: partPayload.thumbnail
      });
      setScanError(undefined);
      if (locationPk) {
        focusOrderRef();
      }
    },
    [focusOrderRef, locationPk]
  );

  const applyLocationPk = useCallback(
    (pk: number) => {
      setLocationPk(pk);
      focusOrderRef();
    },
    [focusOrderRef, setLocationPk]
  );

  const processBarcodeApi = useCallback(
    async (barcode: string) => {
      const response = await api.post(apiUrl(ApiEndpoints.barcode), {
        barcode
      });
      const data = response?.data ?? {};

      if (data.order_ref) {
        applyOrderRef(data.order_ref);
        return;
      }

      if (data.part?.pk) {
        applyPartFromApi(data.part);
        return;
      }

      if (data.stocklocation?.pk) {
        applyLocationPk(data.stocklocation.pk);
        return;
      }

      setScanError(t`No match found for barcode`);
    },
    [applyLocationPk, applyOrderRef, applyPartFromApi]
  );

  const handleBarcode = useCallback(
    async (raw: string) => {
      const barcode = normalizeBarcode(raw);
      if (!barcode) {
        return;
      }

      setScanning(true);
      setScanError(undefined);

      try {
        if (classifyShopFloorScan(barcode) === 'order_ref') {
          applyOrderRef(barcode);
          return;
        }

        await processBarcodeApi(barcode);
      } catch (error) {
        showApiErrorMessage({
          error,
          title: t`Scan Error`,
          message: t`Failed to scan barcode`
        });
      } finally {
        setScanning(false);
      }
    },
    [applyOrderRef, processBarcodeApi]
  );

  const handleMultiBarcode = useCallback(
    async (barcodes: string[]) => {
      const orderCandidates: string[] = [];
      const apiCandidates: string[] = [];

      for (const raw of barcodes) {
        const barcode = normalizeBarcode(raw);
        if (!barcode) continue;
        if (classifyShopFloorScan(barcode) === 'order_ref') {
          orderCandidates.push(barcode);
        } else {
          apiCandidates.push(barcode);
        }
      }

      let nextOrder = orderRef;
      for (const candidate of orderCandidates) {
        nextOrder = preferLongerOrderRef(nextOrder, candidate);
      }
      if (nextOrder !== orderRef) {
        setOrderRef(nextOrder);
      }

      setScanning(true);
      setScanError(undefined);

      try {
        for (const barcode of apiCandidates) {
          const response = await api.post(apiUrl(ApiEndpoints.barcode), {
            barcode
          });
          const data = response?.data ?? {};
          if (data.part?.pk) {
            applyPartFromApi(data.part);
          } else if (data.stocklocation?.pk) {
            applyLocationPk(data.stocklocation.pk);
          }
        }
      } catch (error) {
        showApiErrorMessage({
          error,
          title: t`Scan Error`,
          message: t`Failed to scan barcode`
        });
      } finally {
        setScanning(false);
        if (nextOrder) {
          focusQuantity();
        }
      }
    },
    [applyLocationPk, applyPartFromApi, focusQuantity, orderRef]
  );

  const resetForNextPart = useCallback(() => {
    setPart(null);
    setOrderRef('');
    setQuantity(1);
    setScanError(undefined);
    setScanResetKey((key) => key + 1);
  }, []);

  const validateForm = useCallback((): string | null => {
    if (!part) return t`Scan a part first`;
    if (!locationPk) return t`Scan or select a stock location`;
    if (!orderRef.trim()) return t`Enter or scan an MO/SO number`;
    if (!quantity || quantity <= 0) return t`Enter a positive quantity`;
    return null;
  }, [locationPk, orderRef, part, quantity]);

  const commit = useCallback(
    async (mode: 'add' | 'subtract') => {
      const validation = validateForm();
      if (validation) {
        showNotification({
          color: 'orange',
          title: t`Incomplete`,
          message: validation
        });
        return;
      }

      if (mode === 'add' && !canCreateStock) {
        showNotification({
          color: 'red',
          title: t`Permission denied`,
          message: t`You do not have permission to add stock`
        });
        return;
      }

      if (mode === 'subtract' && !canAdjustStock) {
        showNotification({
          color: 'red',
          title: t`Permission denied`,
          message: t`You do not have permission to remove stock`
        });
        return;
      }

      setCommitting(true);
      hideNotification('quick-count-success');

      try {
        const payload = {
          partPk: part!.pk,
          locationPk: locationPk!,
          orderRef: orderRef.trim(),
          quantity: Number(quantity)
        };

        if (mode === 'add') {
          const outcome = await quickCountAddStock(payload);
          showNotification({
            id: 'quick-count-success',
            color: 'green',
            title: t`Stock added`,
            message:
              outcome === 'added'
                ? t`Quantity added to matching stock at this location`
                : t`New stock item created`
          });
        } else {
          await quickCountSubtractStock(payload);
          showNotification({
            id: 'quick-count-success',
            color: 'green',
            title: t`Stock removed`,
            message: t`Quantity removed from matching stock at this location`
          });
        }

        resetForNextPart();
      } catch (error: any) {
        if (error?.message === 'no_matching_stock') {
          showNotification({
            color: 'red',
            title: t`No matching stock`,
            message: t`No stock item at this location for this part and MO/SO`
          });
        } else {
          showApiErrorMessage({
            error,
            title: t`Error`,
            message: t`Stock update failed`
          });
        }
      } finally {
        setCommitting(false);
      }
    },
    [
      canAdjustStock,
      canCreateStock,
      locationPk,
      orderRef,
      part,
      quantity,
      resetForNextPart,
      validateForm
    ]
  );

  if (!canUsePage) {
    return (
      <>
        <PageTitle title={t`Quick Count`} />
        <Alert color='red' title={t`Permission denied`}>
          <Trans>
            Quick Count needs view access to parts, stock locations, and stock
            items.
          </Trans>
        </Alert>
      </>
    );
  }

  return (
    <>
      <PageTitle title={t`Quick Count`} />
      <Stack gap='md' maw={640}>
        <Text c='dimmed' size='sm'>
          <Trans>
            Scan parts and placards to count stock on the shop floor. Location
            is remembered between parts.
          </Trans>
        </Text>

        <Card withBorder p='md'>
          <Stack gap='sm'>
            <StylishText size='lg'>{t`Scan`}</StylishText>
            <BarcodeInput
              onScan={handleBarcode}
              onMultiScan={handleMultiBarcode}
              processing={scanning}
              error={scanError}
              resetKey={scanResetKey}
              label={t`Barcode`}
              actionText={t`Scan`}
            />
          </Stack>
        </Card>

        {part && (
          <Card withBorder p='md'>
            <Stack gap='md'>
              <Group wrap='nowrap'>
                <Thumbnail
                  src={part.thumbnail ?? undefined}
                  alt={part.name}
                  size={48}
                />
                <Stack gap={2}>
                  <Title order={4}>{part.name}</Title>
                  <Text size='sm' c='dimmed'>
                    {part.IPN ?? ''}
                  </Text>
                  <Button
                    variant='subtle'
                    size='compact-xs'
                    leftSection={<IconPackage size={14} />}
                    onClick={() =>
                      navigate(getDetailUrl(ModelType.part, part.pk))
                    }
                  >
                    <Trans>View part</Trans>
                  </Button>
                </Stack>
              </Group>

              <StandaloneField
                key={`qc-location-${locationPk ?? 'none'}`}
                fieldName='location'
                fieldDefinition={locationFieldDef}
                defaultValue={locationPk ?? undefined}
              />

              <TextInput
                ref={orderRefInputRef}
                label={t`MO/SO Number`}
                description={t`Full order barcode from the placard`}
                value={orderRef}
                onChange={(event) => setOrderRef(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    focusQuantity();
                  }
                }}
              />

              <NumberInput
                ref={quantityInputRef}
                label={t`Quantity`}
                min={0}
                decimalScale={5}
                value={quantity}
                onChange={(value) => {
                  if (value === '' || value === undefined) {
                    setQuantity('');
                    return;
                  }
                  setQuantity(
                    typeof value === 'number' ? value : Number(value)
                  );
                }}
              />

              <Group grow>
                <Button
                  color='green'
                  leftSection={<IconPlus size={18} />}
                  loading={committing}
                  disabled={!canCreateStock}
                  onClick={() => commit('add')}
                >
                  <Trans>Add</Trans>
                </Button>
                <Button
                  color='red'
                  leftSection={<IconMinus size={18} />}
                  loading={committing}
                  disabled={!canAdjustStock}
                  onClick={() => commit('subtract')}
                >
                  <Trans>Subtract</Trans>
                </Button>
              </Group>
            </Stack>
          </Card>
        )}
      </Stack>
    </>
  );
}
