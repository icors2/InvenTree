export type PlacardEntryField = 'part' | 'location' | 'order' | 'qty';

export type PlacardFieldPresence = {
  hasPart: boolean;
  hasLocation: boolean;
  hasOrder: boolean;
  hasQty: boolean;
};

/** Fields the placard read did not populate (used for orange entry hints). */
export function missingPlacardFields(
  presence: PlacardFieldPresence
): PlacardEntryField[] {
  const missing: PlacardEntryField[] = [];
  if (!presence.hasPart) {
    missing.push('part');
  }
  if (!presence.hasLocation) {
    missing.push('location');
  }
  if (!presence.hasOrder) {
    missing.push('order');
  }
  if (!presence.hasQty) {
    missing.push('qty');
  }
  return missing;
}

export function allPlacardFieldsMissing(): PlacardEntryField[] {
  return missingPlacardFields({
    hasPart: false,
    hasLocation: false,
    hasOrder: false,
    hasQty: false
  });
}
