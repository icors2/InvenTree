export type QuickCountFormSnapshot = {
  partPk: number | null;
  unknownPartIpn: string | null;
  locationPk: number | null;
  quantity: number | '';
};

type QuickCountValidateMessages = {
  selectPart: string;
  subtractNeedsPart: string;
  selectLocation: string;
  positiveQuantity: string;
};

export function quickCountValidateForm(
  snapshot: QuickCountFormSnapshot,
  mode: 'add' | 'subtract',
  messages: QuickCountValidateMessages
): string | null {
  const hasPart = snapshot.partPk != null;
  const hasUnknown = Boolean(snapshot.unknownPartIpn?.trim());

  if (!hasPart && !hasUnknown) {
    return messages.selectPart;
  }
  if (mode === 'subtract' && !hasPart) {
    return messages.subtractNeedsPart;
  }
  if (!snapshot.locationPk) {
    return messages.selectLocation;
  }
  if (typeof snapshot.quantity !== 'number' || snapshot.quantity <= 0) {
    return messages.positiveQuantity;
  }
  return null;
}

export function quickCountCanCommit(snapshot: QuickCountFormSnapshot): boolean {
  return (
    (snapshot.partPk != null || Boolean(snapshot.unknownPartIpn?.trim())) &&
    snapshot.locationPk != null &&
    typeof snapshot.quantity === 'number' &&
    snapshot.quantity > 0
  );
}

export function quickCountCanCommitSubtract(
  snapshot: QuickCountFormSnapshot
): boolean {
  return (
    quickCountCanCommit(snapshot) &&
    snapshot.partPk != null &&
    !snapshot.unknownPartIpn?.trim()
  );
}
