import { api } from '../App';

/** POST /plugin/shopfloorbarcode/find/ — grouped in-stock rows for Quick Count Find. */
export const SHOPFLOOR_FIND_URL = '/plugin/shopfloorbarcode/find/';

export type QuickCountFindSearchType = 'part' | 'order' | 'location';

export type QuickCountFindResultRow = {
  location_pk: number;
  location_name: string;
  location_path: string;
  part_pk: number;
  part_ipn: string;
  part_name: string;
  part_description: string;
  part_pending: boolean;
  order_ref: string | null;
  quantity: number;
  updated: string | null;
  mock: boolean;
};

export type QuickCountFindResponse = {
  search_type: QuickCountFindSearchType;
  query: string;
  error:
    | null
    | 'empty_query'
    | 'invalid_search_type'
    | 'part_not_found'
    | 'location_not_found'
    | 'location_ambiguous'
    | 'location_structural'
    | 'no_stock';
  resolved: {
    part: {
      pk: number;
      IPN: string;
      name: string;
      pending: boolean;
    } | null;
    location: {
      pk: number;
      name: string;
      path: string;
    } | null;
    order_ref: string | null;
  };
  results: QuickCountFindResultRow[];
  result_count: number;
  truncated: boolean;
  location_ambiguous_message?: string;
};

export async function postQuickCountFind(
  searchType: QuickCountFindSearchType,
  query: string
): Promise<QuickCountFindResponse> {
  const response = await api.post(SHOPFLOOR_FIND_URL, {
    search_type: searchType,
    query
  });
  return response.data as QuickCountFindResponse;
}
