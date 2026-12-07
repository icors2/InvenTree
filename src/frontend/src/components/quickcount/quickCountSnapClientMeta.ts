/** Last in-page snap metadata attached to shop-floor placard uploads. */

export type QuickCountSnapClientMeta = Record<string, unknown>;

let lastSnapClientMeta: QuickCountSnapClientMeta | null = null;

export function setQuickCountSnapClientMeta(
  meta: QuickCountSnapClientMeta | null
): void {
  lastSnapClientMeta = meta;
}

export function mergeQuickCountSnapClientMeta(
  patch: QuickCountSnapClientMeta
): void {
  lastSnapClientMeta = { ...(lastSnapClientMeta ?? {}), ...patch };
}

export function appendSnapClientMeta(form: FormData): void {
  const meta: QuickCountSnapClientMeta = {
    ...(lastSnapClientMeta ?? {}),
    userAgent:
      typeof navigator !== 'undefined' ? navigator.userAgent : undefined
  };
  if (Object.keys(meta).length === 0) {
    return;
  }
  form.append('snap_client_meta', JSON.stringify(meta));
}
