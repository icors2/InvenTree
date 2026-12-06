import { ApiEndpoints, apiUrl } from '@lib/index';
import { api } from '../App';

import {
  QuickCountInsufficientStockError,
  type QuickCountSubtractLine,
  normalizeQuickCountOrderRef,
  planQuickCountSubtract
} from './quickCountSubtractPlan';

export { normalizeQuickCountOrderRef };

export type QuickCountPart = {
  pk: number;
  name: string;
  IPN?: string;
  thumbnail?: string | null;
};

export type QuickCountStockCandidate = {
  pk: number;
  quantity: number;
  orderRef: string | null;
  creationDate: string;
};

export { QuickCountInsufficientStockError };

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

async function patchStockMetadata(
  stockPk: number,
  metadata: Record<string, unknown>
): Promise<void> {
  const url = `${apiUrl(ApiEndpoints.stock_item_list, stockPk)}metadata/`;
  const rsp = await api.patch(
    url,
    { metadata },
    {
      validateStatus: (status) => status === 200 || status === 301
    }
  );
  if (rsp.status === 301) {
    const redirect =
      rsp.headers.location ?? rsp.headers.Location ?? rsp.request?.responseURL;
    if (!redirect) {
      throw new Error('metadata_patch_redirect_missing');
    }
    const followUrl = redirect.startsWith('http')
      ? new URL(redirect).pathname
      : redirect;
    await api.patch(followUrl, { metadata });
    return;
  }
  if (rsp.status !== 200) {
    throw new Error(`metadata_patch_failed_${rsp.status}`);
  }
}

export async function writeStockOrderRef(
  stockPk: number,
  orderRef: string
): Promise<void> {
  const normalized = normalizeQuickCountOrderRef(orderRef);
  if (!normalized) {
    return;
  }
  await patchStockMetadata(stockPk, { order_ref: normalized });
}

async function listEligibleStockItems(
  partPk: number,
  locationPk: number
): Promise<QuickCountStockCandidate[]> {
  const listRsp = await api.get(apiUrl(ApiEndpoints.stock_item_list), {
    params: {
      part: partPk,
      location: locationPk,
      in_stock: true
    }
  });

  const rows: any[] = listRsp.data?.results ?? listRsp.data ?? [];
  const eligible = rows.filter((row) => !row.serial);
  const candidates: QuickCountStockCandidate[] = [];

  for (const row of eligible) {
    const metaOrder = await readOrderRef(row.pk);
    const creationDate =
      typeof row.creation_date === 'string'
        ? row.creation_date
        : new Date(0).toISOString();
    candidates.push({
      pk: row.pk,
      quantity: Number(row.quantity) || 0,
      orderRef: metaOrder?.trim() ? metaOrder.trim() : null,
      creationDate
    });
  }

  return candidates;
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
  const normalized = normalizeQuickCountOrderRef(orderRef);
  const candidates = await listEligibleStockItems(partPk, locationPk);

  const exactMatches = candidates.filter(
    (row) =>
      row.orderRef &&
      normalizeQuickCountOrderRef(row.orderRef) === normalized &&
      normalized
  );
  if (exactMatches.length >= 1) {
    exactMatches.sort(
      (a, b) =>
        Date.parse(a.creationDate) - Date.parse(b.creationDate) || a.pk - b.pk
    );
    return exactMatches[0].pk;
  }

  const emptyOrder = candidates.filter((row) => !row.orderRef?.trim());

  if (normalized && emptyOrder.length === 1) {
    return emptyOrder[0].pk;
  }

  if (!normalized && emptyOrder.length === 1) {
    return emptyOrder[0].pk;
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
    if (orderRef.trim()) {
      await writeStockOrderRef(existingPk, orderRef);
    }
    return 'added';
  }

  const createRsp = await api.post(apiUrl(ApiEndpoints.stock_item_list), {
    part: partPk,
    location: locationPk,
    quantity
  });

  const newPk = createRsp.data?.pk;
  if (!newPk) {
    throw new Error('stock_create_missing_pk');
  }

  if (orderRef.trim()) {
    await writeStockOrderRef(newPk, orderRef);
  }

  return 'created';
}

export type QuickCountSubtractOutcome = {
  orderFallback: boolean;
};

export async function quickCountSubtractStock(options: {
  partPk: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
}): Promise<QuickCountSubtractOutcome> {
  const candidates = await listEligibleStockItems(
    options.partPk,
    options.locationPk
  );

  const lines: QuickCountSubtractLine[] = candidates.map((row) => ({
    pk: row.pk,
    quantity: row.quantity,
    orderRef: row.orderRef,
    creationDate: row.creationDate
  }));

  const plan = planQuickCountSubtract(
    lines,
    options.quantity,
    options.orderRef
  );

  for (const allocation of plan.allocations) {
    await api.post(apiUrl(ApiEndpoints.stock_remove), {
      items: [{ pk: allocation.pk, quantity: allocation.quantity }],
      notes: options.note ?? ''
    });
  }

  return { orderFallback: plan.orderFallback };
}
