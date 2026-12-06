export function normalizeQuickCountOrderRef(ref: string): string {
  return ref.trim().toUpperCase();
}

export type QuickCountSubtractLine = {
  pk: number;
  quantity: number;
  orderRef: string | null;
  creationDate: string;
};

export type QuickCountSubtractAllocation = {
  pk: number;
  quantity: number;
};

export type QuickCountSubtractPlan = {
  allocations: QuickCountSubtractAllocation[];
  /** True when MO/SO was provided but some qty was taken from non-matching stock. */
  orderFallback: boolean;
  totalAvailable: number;
};

export class QuickCountInsufficientStockError extends Error {
  readonly requested: number;

  readonly available: number;

  constructor(requested: number, available: number) {
    super('insufficient_stock');
    this.name = 'QuickCountInsufficientStockError';
    this.requested = requested;
    this.available = available;
  }
}

function fifoCompare(
  a: QuickCountSubtractLine,
  b: QuickCountSubtractLine
): number {
  const ta = Date.parse(a.creationDate) || 0;
  const tb = Date.parse(b.creationDate) || 0;
  if (ta !== tb) {
    return ta - tb;
  }
  return a.pk - b.pk;
}

function isEmptyOrderRef(ref: string | null | undefined): boolean {
  return !ref?.trim();
}

export function planQuickCountSubtract(
  lines: QuickCountSubtractLine[],
  requestedQty: number,
  orderRef: string
): QuickCountSubtractPlan {
  if (requestedQty <= 0) {
    return { allocations: [], orderFallback: false, totalAvailable: 0 };
  }

  const eligible = lines.filter((line) => line.quantity > 0);
  const totalAvailable = eligible.reduce((sum, line) => sum + line.quantity, 0);

  if (totalAvailable < requestedQty) {
    throw new QuickCountInsufficientStockError(requestedQty, totalAvailable);
  }

  const normalizedOrder = normalizeQuickCountOrderRef(orderRef);
  const taken = new Map<number, number>();
  let remaining = requestedQty;
  let orderFallback = false;

  const addTake = (pk: number, qty: number) => {
    if (qty <= 0) {
      return;
    }
    taken.set(pk, (taken.get(pk) ?? 0) + qty);
    remaining -= qty;
  };

  const availableOnLine = (line: QuickCountSubtractLine) =>
    line.quantity - (taken.get(line.pk) ?? 0);

  if (normalizedOrder) {
    const orderMatches = eligible
      .filter(
        (line) =>
          line.orderRef &&
          normalizeQuickCountOrderRef(line.orderRef) === normalizedOrder
      )
      .sort(fifoCompare);

    if (orderMatches.length === 0) {
      orderFallback = true;
    } else {
      for (const line of orderMatches) {
        if (remaining <= 0) {
          break;
        }
        const take = Math.min(remaining, availableOnLine(line));
        addTake(line.pk, take);
      }
      if (remaining > 0) {
        orderFallback = true;
      }
    }
  }

  if (remaining > 0) {
    const fallbackPool = [...eligible].sort((a, b) => {
      const aEmpty = isEmptyOrderRef(a.orderRef);
      const bEmpty = isEmptyOrderRef(b.orderRef);
      if (aEmpty !== bEmpty) {
        return aEmpty ? -1 : 1;
      }
      return fifoCompare(a, b);
    });

    for (const line of fallbackPool) {
      if (remaining <= 0) {
        break;
      }
      const take = Math.min(remaining, availableOnLine(line));
      addTake(line.pk, take);
    }
  }

  if (remaining > 0) {
    throw new QuickCountInsufficientStockError(requestedQty, totalAvailable);
  }

  const allocations: QuickCountSubtractAllocation[] = [];
  for (const [pk, quantity] of taken.entries()) {
    if (quantity > 0) {
      allocations.push({ pk, quantity });
    }
  }

  return {
    allocations,
    orderFallback: Boolean(normalizedOrder && orderFallback),
    totalAvailable
  };
}
