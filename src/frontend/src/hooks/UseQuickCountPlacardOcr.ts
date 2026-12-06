import { useCallback } from 'react';

import { api } from '../App';
import { appendSnapClientMeta } from '../components/quickcount/quickCountSnapClientMeta';

export type PlacardOcrQtyResult = {
  qty?: number;
  raw_text?: string;
};

export const SHOPFLOOR_PLACARD_OCR_URL = '/plugin/shopfloorbarcode/ocr-qty/';

export async function postPlacardOcrQty(
  image: Blob | File
): Promise<PlacardOcrQtyResult> {
  const form = new FormData();
  form.append(
    'image',
    image,
    image instanceof File ? image.name : 'placard.jpg'
  );
  appendSnapClientMeta(form);

  try {
    const response = await api.post(SHOPFLOOR_PLACARD_OCR_URL, form, {
      timeout: 30_000,
      headers: { 'Content-Type': 'multipart/form-data' }
    });
    return response?.data ?? {};
  } catch {
    return {};
  }
}

export function useQuickCountPlacardOcr(applyQuantity: (qty: number) => void): {
  runOcrOnImage: (image: Blob | File) => Promise<void>;
} {
  const runOcrOnImage = useCallback(
    async (image: Blob | File) => {
      const result = await postPlacardOcrQty(image);
      if (result.qty !== undefined && result.qty > 0) {
        applyQuantity(result.qty);
      }
    },
    [applyQuantity]
  );

  return { runOcrOnImage };
}
