import { api } from '../App';
import { normalizeQuickCountOrderRef } from './quickCountSubtractPlan';

export { normalizeQuickCountOrderRef };

export const SHOPFLOOR_QUICK_COUNT_URL =
  '/plugin/shopfloorbarcode/quick-count/';

export type QuickCountPart = {
  pk: number;
  name: string;
  IPN?: string;
  thumbnail?: string | null;
  description?: string;
};

export class QuickCountInsufficientStockError extends Error {
  readonly requested: number;

  readonly available: number;

  constructor(requested: number, available: number) {
    super('insufficient_stock');
    this.name = 'QuickCountInsufficientStockError';
    this.requested = requested;
    this.available = available;
  }
}

type QuickCountAdjustResponse =
  | {
      action: 'created' | 'added';
      stock_item_pk: number;
      order_ref?: string | null;
      pending?: boolean;
      pending_part_created?: boolean;
      pending_part_ipn?: string;
      pending_parts_url?: string;
      pending_category_pk?: number;
      part?: QuickCountPart;
    }
  | {
      order_fallback: boolean;
      allocations: { pk: number; quantity: number }[];
      total_available: number;
    };

async function postQuickCountAdjust(body: {
  mode: 'add' | 'subtract';
  partPk?: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
  createPendingPart?: boolean;
  pendingPartIpn?: string;
  source?: string;
}): Promise<QuickCountAdjustResponse> {
  const payload: Record<string, unknown> = {
    mode: body.mode,
    location: body.locationPk,
    order_ref: body.orderRef,
    quantity: body.quantity,
    notes: body.note ?? ''
  };

  if (body.createPendingPart) {
    payload.create_pending_part = true;
    payload.pending_part_ipn = body.pendingPartIpn ?? '';
    if (body.source) {
      payload.source = body.source;
    }
  } else if (body.partPk != null) {
    payload.part = body.partPk;
  }

  try {
    const response = await api.post(SHOPFLOOR_QUICK_COUNT_URL, payload);
    return response.data ?? {};
  } catch (error: any) {
    const data = error?.response?.data;
    if (data?.error === 'insufficient_stock') {
      throw new QuickCountInsufficientStockError(
        Number(data.requested),
        Number(data.available)
      );
    }
    throw error;
  }
}

export type QuickCountAddStockResult = {
  action: 'created' | 'added';
  pending?: boolean;
  pendingPartCreated?: boolean;
  pendingPartIpn?: string;
  pendingPartsUrl?: string;
  part?: QuickCountPart;
};

export async function quickCountAddStock(options: {
  partPk?: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
  createPendingPart?: boolean;
  pendingPartIpn?: string;
  source?: string;
}): Promise<QuickCountAddStockResult> {
  const result = await postQuickCountAdjust({ ...options, mode: 'add' });
  if ('action' in result) {
    return {
      action: result.action,
      pending: result.pending,
      pendingPartCreated: result.pending_part_created,
      pendingPartIpn: result.pending_part_ipn,
      pendingPartsUrl: result.pending_parts_url,
      part: result.part
    };
  }
  throw new Error('quick_count_add_unexpected_response');
}

export type QuickCountSubtractOutcome = {
  orderFallback: boolean;
  allocations: { pk: number; quantity: number }[];
};

export async function quickCountSubtractStock(options: {
  partPk: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
}): Promise<QuickCountSubtractOutcome> {
  const result = await postQuickCountAdjust({ ...options, mode: 'subtract' });
  if ('order_fallback' in result) {
    return {
      orderFallback: Boolean(result.order_fallback),
      allocations: result.allocations ?? []
    };
  }
  throw new Error('quick_count_subtract_unexpected_response');
}
