import { ApiEndpoints, apiUrl } from '@lib/index';
import { api } from '../App';
import { extractErrorMessage } from '../functions/api';

export type QuickCountBarcodeResult = {
  part?: { pk: number; name: string; IPN?: string; thumbnail?: string | null };
  stocklocation?: { pk: number };
  order_ref?: string;
  unmatched_part_ipn?: string;
  error?: string;
};

export async function postQuickCountBarcode(
  barcode: string
): Promise<QuickCountBarcodeResult> {
  try {
    const response = await api.post(apiUrl(ApiEndpoints.barcode), { barcode });
    return response?.data ?? {};
  } catch (error) {
    const message = extractErrorMessage({
      error,
      field: 'error',
      defaultMessage: ''
    });
    return { error: message || undefined };
  }
}

export function pickStockLocationPk(
  data: QuickCountBarcodeResult
): number | undefined {
  return data.stocklocation?.pk;
}
