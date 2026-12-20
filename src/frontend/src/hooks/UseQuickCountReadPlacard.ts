import { useCallback } from 'react';

import { api } from '../App';
import { appendSnapClientMeta } from '../components/quickcount/quickCountSnapClientMeta';

export type PlacardBarcodeBBox = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type PlacardBarcodeHit = {
  text: string;
  format: string;
  bbox?: PlacardBarcodeBBox;
};

export type PlacardQrMeta = {
  v?: string;
  of?: string;
  op?: string;
  due?: string;
};

export type ReadPlacardResult = {
  part?: {
    pk: number;
    name: string;
    IPN?: string;
    thumbnail?: string | null;
  };
  unmatched_part_ipn?: string;
  stocklocation?: {
    pk: number;
    name: string;
  };
  order_ref?: string;
  order_ref_source?: 'barcode' | 'text' | 'qr';
  order_ref_text_hint?: string;
  order_header_ocr_text?: string;
  order_header_ocr_used?: boolean;
  qty?: number;
  barcodes?: PlacardBarcodeHit[];
  raw_text?: string;
  placard_qr?: boolean;
  qr?: PlacardQrMeta;
  error?: string;
};

export const SHOPFLOOR_READ_PLACARD_URL =
  '/plugin/shopfloorbarcode/read-placard/';

export type NormalizedCrop = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type ReadPlacardOptions = {
  expect?: 'placard' | 'part' | 'location' | 'order' | 'qty';
  crop?: NormalizedCrop;
  cropRetry?: boolean;
};

function normalizedCropFields(crop: NormalizedCrop) {
  const left = Math.max(0, Math.min(1, crop.left));
  const top = Math.max(0, Math.min(1, crop.top));
  const right = Math.max(0, Math.min(1, crop.right));
  const bottom = Math.max(0, Math.min(1, crop.bottom));
  return {
    crop_left: String(left),
    crop_top: String(top),
    crop_right: String(right),
    crop_bottom: String(bottom)
  };
}

export async function postReadPlacard(
  image: Blob | File,
  options: ReadPlacardOptions = {}
): Promise<ReadPlacardResult> {
  const form = new FormData();
  form.append(
    'image',
    image,
    image instanceof File ? image.name : 'placard.jpg'
  );

  if (options.expect) {
    form.append('expect', options.expect);
  }
  if (options.cropRetry) {
    form.append('crop_retry', 'true');
  }
  if (options.crop) {
    const fields = normalizedCropFields(options.crop);
    form.append('crop_left', fields.crop_left);
    form.append('crop_top', fields.crop_top);
    form.append('crop_right', fields.crop_right);
    form.append('crop_bottom', fields.crop_bottom);
  }

  appendSnapClientMeta(form);

  try {
    const response = await api.post(SHOPFLOOR_READ_PLACARD_URL, form, {
      timeout: 30_000,
      headers: { 'Content-Type': 'multipart/form-data' }
    });
    return response?.data ?? {};
  } catch {
    return {};
  }
}

export function useQuickCountReadPlacard(): {
  readPlacard: (
    image: Blob | File,
    options?: ReadPlacardOptions
  ) => Promise<ReadPlacardResult>;
} {
  const readPlacard = useCallback(
    (image: Blob | File, options?: ReadPlacardOptions) =>
      postReadPlacard(image, options),
    []
  );

  return { readPlacard };
}
