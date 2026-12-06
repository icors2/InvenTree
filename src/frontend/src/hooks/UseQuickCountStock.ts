import { ApiEndpoints, apiUrl } from '@lib/index';
import { api } from '../App';

export type QuickCountPart = {
  pk: number;
  name: string;
  IPN?: string;
  thumbnail?: string | null;
};

async function readOrderRef(stockPk: number): Promise<string | undefined> {
  const metaUrl = `${apiUrl(ApiEndpoints.stock_item_list, stockPk)}metadata/`;
  try {
    const rsp = await api.get(metaUrl);
    const meta = rsp.data?.metadata ?? rsp.data;
    const value = meta?.order_ref;
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Find a non-serialized stock item at location for part with matching order_ref metadata.
 */
export async function findQuickCountStockItem(options: {
  partPk: number;
  locationPk: number;
  orderRef: string;
}): Promise<number | null> {
  const { partPk, locationPk, orderRef } = options;
  const normalizedOrder = orderRef.trim();

  const listRsp = await api.get(apiUrl(ApiEndpoints.stock_item_list), {
    params: {
      part: partPk,
      location: locationPk,
      in_stock: true
    }
  });

  const candidates: any[] = listRsp.data?.results ?? listRsp.data ?? [];
  const eligible = candidates.filter((row) => !row.serial);

  for (const row of eligible) {
    const metaOrder = await readOrderRef(row.pk);
    if (metaOrder?.trim() === normalizedOrder) {
      return row.pk;
    }
  }

  return null;
}

export async function quickCountAddStock(options: {
  partPk: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
}): Promise<'created' | 'added'> {
  const { partPk, locationPk, orderRef, quantity, note } = options;

  const existingPk = await findQuickCountStockItem({
    partPk,
    locationPk,
    orderRef
  });

  if (existingPk) {
    await api.post(apiUrl(ApiEndpoints.stock_add), {
      items: [{ pk: existingPk, quantity }],
      notes: note ?? ''
    });
    return 'added';
  }

  const createRsp = await api.post(apiUrl(ApiEndpoints.stock_item_list), {
    part: partPk,
    location: locationPk,
    quantity
  });

  const newPk = createRsp.data?.pk;
  if (newPk && orderRef.trim()) {
    const metaUrl = `${apiUrl(ApiEndpoints.stock_item_list, newPk)}metadata/`;
    await api.patch(metaUrl, {
      metadata: { order_ref: orderRef.trim() }
    });
  }

  return 'created';
}

export async function quickCountSubtractStock(options: {
  partPk: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
}): Promise<void> {
  const pk = await findQuickCountStockItem(options);
  if (!pk) {
    throw new Error('no_matching_stock');
  }

  await api.post(apiUrl(ApiEndpoints.stock_remove), {
    items: [{ pk, quantity: options.quantity }],
    notes: options.note ?? ''
  });
}
