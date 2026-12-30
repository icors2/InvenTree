export type QuickCountManualPartSearchOption = {
  value: unknown;
  data?: { IPN?: string; ipn?: string };
};

/** Offer "use typed IPN" when search text does not exactly match a part IPN in the list. */
export function quickCountManualPartShouldOfferUnknownSubmit(
  searchText: string,
  options: QuickCountManualPartSearchOption[]
): boolean {
  const trimmed = searchText.trim();
  if (!trimmed) {
    return false;
  }

  const hasExactIpn = options.some((opt) => {
    const ipn = opt.data?.IPN ?? opt.data?.ipn ?? '';
    return String(ipn).toLowerCase() === trimmed.toLowerCase();
  });

  return !hasExactIpn;
}
