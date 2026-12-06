import { useCallback, useEffect, useState } from 'react';

export type SnapCapturePath =
  | 'one_shot_image_capture'
  | 'one_shot_canvas'
  | 'preview_image_capture'
  | 'preview_canvas'
  | 'file_input'
  | 'cancelled'
  | 'failed';

export type SnapDebugLine = {
  at: string;
  message: string;
  detail?: string;
};

const MAX_LINES = 40;
const lines: SnapDebugLine[] = [];
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

export function logSnapDebug(
  message: string,
  detail?: Record<string, unknown>
): void {
  const entry: SnapDebugLine = {
    at: new Date().toISOString().slice(11, 23),
    message,
    detail: detail ? JSON.stringify(detail) : undefined
  };
  lines.push(entry);
  if (lines.length > MAX_LINES) {
    lines.shift();
  }
  console.info('[quick-count-snap]', message, detail ?? '');
  notify();
}

export function getSnapDebugLines(): readonly SnapDebugLine[] {
  return lines;
}

export function useSnapDebugLines(): readonly SnapDebugLine[] {
  const [, bump] = useState(0);
  const refresh = useCallback(() => bump((n) => n + 1), []);
  useEffect(() => {
    listeners.add(refresh);
    return () => {
      listeners.delete(refresh);
    };
  }, [refresh]);
  return lines;
}

export function isSnapDebugPanelEnabled(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return new URLSearchParams(window.location.search).get('debug') === '1';
}
