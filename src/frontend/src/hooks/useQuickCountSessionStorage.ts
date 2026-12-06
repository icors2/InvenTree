import { useEffect } from 'react';

import type { QuickCountPart } from './UseQuickCountStock';

const SESSION_KEY = 'quick-count-workbench-session-v1';

export type QuickCountSessionSnapshot = {
  part: QuickCountPart | null;
  locationPk: number | null;
  orderRef: string;
  quantity: number | '';
  savedAt: number;
};

export function readQuickCountSession(): QuickCountSessionSnapshot | null {
  if (typeof sessionStorage === 'undefined') {
    return null;
  }
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as QuickCountSessionSnapshot;
    if (!parsed || typeof parsed.savedAt !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function sessionSnapshotHasWorkbenchData(
  snapshot: QuickCountSessionSnapshot
): boolean {
  return Boolean(
    snapshot.part ||
      snapshot.locationPk ||
      snapshot.orderRef.trim() ||
      (typeof snapshot.quantity === 'number' && snapshot.quantity > 0)
  );
}

export function clearQuickCountSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore quota / private mode
  }
}

export function usePersistQuickCountSession(snapshot: {
  part: QuickCountPart | null;
  locationPk: number | null;
  orderRef: string;
  quantity: number | '';
}): void {
  useEffect(() => {
    const payload: QuickCountSessionSnapshot = {
      ...snapshot,
      savedAt: Date.now()
    };
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(payload));
    } catch {
      // ignore — iOS may evict under memory pressure
    }
  }, [
    snapshot.part,
    snapshot.locationPk,
    snapshot.orderRef,
    snapshot.quantity
  ]);
}
