import { useCallback, useEffect, useRef } from 'react';

/**
 * Collect distinct scan values arriving in quick succession (keyboard wedge),
 * then flush as one batch after idleMs of silence.
 */
export function useScanBurstBuffer(
  onFlush: (values: string[]) => void,
  idleMs = 500
): (value: string) => void {
  const pendingRef = useRef<Set<string>>(new Set());
  const timerRef = useRef<number | null>(null);
  const onFlushRef = useRef(onFlush);

  useEffect(() => {
    onFlushRef.current = onFlush;
  }, [onFlush]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return useCallback(
    (value: string) => {
      if (!value) {
        return;
      }

      pendingRef.current.add(value);

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }

      timerRef.current = window.setTimeout(() => {
        const batch = [...pendingRef.current];
        pendingRef.current.clear();
        timerRef.current = null;
        if (batch.length > 0) {
          onFlushRef.current(batch);
        }
      }, idleMs);
    },
    [idleMs]
  );
}
