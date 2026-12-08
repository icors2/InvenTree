import { api } from '../App';

export const SHOPFLOOR_MOVE_LOCATION_PREVIEW_URL =
  '/plugin/shopfloorbarcode/move-location/preview/';
export const SHOPFLOOR_MOVE_LOCATION_URL =
  '/plugin/shopfloorbarcode/move-location/';

export type QuickCountMoveLocationInfo = {
  pk: number;
  name: string;
  path: string;
};

export type QuickCountMoveLocationLine = {
  part_pk: number;
  part_ipn: string;
  part_name: string;
  quantity: number;
  order_ref?: string | null;
};

export type QuickCountMoveChildLocation = {
  pk: number;
  name: string;
  path: string;
  stock_row_count: number;
  part_count: number;
};

export type QuickCountMoveLocationPreview = {
  error?: string;
  source?: QuickCountMoveLocationInfo;
  destination?: QuickCountMoveLocationInfo;
  items?: Array<{
    stock_item_pk: number;
    part_pk: number;
    part_ipn: string;
    part_name: string;
    quantity: number;
    order_ref?: string | null;
  }>;
  stock_row_count?: number;
  distinct_part_count?: number;
  part_summary?: QuickCountMoveLocationLine[];
  child_locations_with_stock?: QuickCountMoveChildLocation[];
};

export type QuickCountMoveLocationResult = {
  error?: string;
  source?: QuickCountMoveLocationInfo;
  destination?: QuickCountMoveLocationInfo;
  moved_stock_row_count?: number;
  distinct_part_count?: number;
  part_summary?: QuickCountMoveLocationLine[];
};

async function readPluginJson<T>(promise: Promise<{ data?: T }>): Promise<T> {
  try {
    const response = await promise;
    return (response?.data ?? {}) as T;
  } catch (error: unknown) {
    const responseData = (error as { response?: { data?: T } })?.response?.data;
    if (responseData && typeof responseData === 'object') {
      return responseData;
    }
    throw error;
  }
}

export async function postQuickCountMoveLocationPreview(
  sourcePk: number,
  destinationPk: number
): Promise<QuickCountMoveLocationPreview> {
  return readPluginJson(
    api.post(SHOPFLOOR_MOVE_LOCATION_PREVIEW_URL, {
      source: sourcePk,
      destination: destinationPk
    })
  );
}

export async function postQuickCountMoveLocation(
  sourcePk: number,
  destinationPk: number
): Promise<QuickCountMoveLocationResult> {
  return readPluginJson(
    api.post(SHOPFLOOR_MOVE_LOCATION_URL, {
      source: sourcePk,
      destination: destinationPk
    })
  );
}
