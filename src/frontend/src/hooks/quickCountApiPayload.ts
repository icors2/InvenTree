import type { QuickCountPart } from './UseQuickCountStock';

type Recordish = Record<string, unknown>;

function asRecord(value: unknown): Recordish | null {
  if (value && typeof value === 'object') {
    return value as Recordish;
  }
  return null;
}

function readString(record: Recordish, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function readPk(record: Recordish): number | null {
  const pk = record.pk;
  if (typeof pk === 'number' && Number.isFinite(pk)) {
    return pk;
  }
  if (typeof pk === 'string' && pk.trim()) {
    const parsed = Number(pk);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Barcode / read-placard APIs may return flat part fields or `format_matched_response`
 * with nested `instance` serializer data.
 */
export function quickCountPartFromPayload(raw: unknown): QuickCountPart | null {
  const root = asRecord(raw);
  if (!root) {
    return null;
  }

  const instance = asRecord(root.instance) ?? root;
  const pk = readPk(root) ?? readPk(instance);
  if (!pk) {
    return null;
  }

  const name =
    readString(instance, 'name') ??
    readString(root, 'name') ??
    readString(instance, 'full_name') ??
    '';

  const IPN =
    readString(instance, 'IPN') ??
    readString(root, 'IPN') ??
    readString(instance, 'ipn') ??
    readString(root, 'ipn');

  const thumbnailRaw =
    readString(instance, 'thumbnail') ?? readString(root, 'thumbnail');

  const description =
    readString(instance, 'description') ?? readString(root, 'description');

  return {
    pk,
    name,
    IPN,
    thumbnail: thumbnailRaw ?? null,
    description
  };
}

export function quickCountStockLocationFromPayload(
  raw: unknown
): { pk: number; name?: string } | null {
  const root = asRecord(raw);
  if (!root) {
    return null;
  }
  const instance = asRecord(root.instance) ?? root;
  const pk = readPk(root) ?? readPk(instance);
  if (!pk) {
    return null;
  }
  const name =
    readString(instance, 'name') ??
    readString(root, 'name') ??
    readString(instance, 'pathstring') ??
    readString(root, 'pathstring');
  return name ? { pk, name } : { pk };
}
