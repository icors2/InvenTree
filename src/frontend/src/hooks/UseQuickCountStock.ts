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
    }
  | {
      order_fallback: boolean;
      allocations: { pk: number; quantity: number }[];
      total_available: number;
    };

async function postQuickCountAdjust(body: {
  mode: 'add' | 'subtract';
  partPk: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
}): Promise<QuickCountAdjustResponse> {
  try {
    const response = await api.post(SHOPFLOOR_QUICK_COUNT_URL, {
      mode: body.mode,
      part: body.partPk,
      location: body.locationPk,
      order_ref: body.orderRef,
      quantity: body.quantity,
      notes: body.note ?? ''
    });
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

export async function quickCountAddStock(options: {
  partPk: number;
  locationPk: number;
  orderRef: string;
  quantity: number;
  note?: string;
}): Promise<'created' | 'added'> {
  const result = await postQuickCountAdjust({ ...options, mode: 'add' });
  if ('action' in result) {
    return result.action;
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
