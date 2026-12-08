/** Whether trimmed part name should be shown separately from the IPN. */
export function partIpnAndNameDiffer(
  ipn?: string | null,
  name?: string | null
): boolean {
  const normalizedIpn = (ipn ?? '').trim();
  const normalizedName = (name ?? '').trim();
  if (!normalizedIpn || !normalizedName) {
    return false;
  }
  return (
    normalizedIpn.localeCompare(normalizedName, undefined, {
      sensitivity: 'accent'
    }) !== 0
  );
}

/** Primary label: IPN once; append name only when it differs (case-insensitive). */
export function quickCountPartPrimaryLabel(
  ipn?: string | null,
  name?: string | null
): string {
  const normalizedIpn = (ipn ?? '').trim();
  const normalizedName = (name ?? '').trim();
  if (!normalizedIpn) {
    return normalizedName;
  }
  if (!partIpnAndNameDiffer(normalizedIpn, normalizedName)) {
    return normalizedIpn;
  }
  return `${normalizedIpn} — ${normalizedName}`;
}
