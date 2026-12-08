import {
  type ReactNode,
  type RefObject,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef
} from 'react';

export type QuickCountScanTarget =
  | 'placard'
  | 'part'
  | 'location'
  | 'order'
  | 'qty'
  | 'move_source'
  | 'move_destination';

export type QuickCountScannerContextValue = {
  scanTarget: QuickCountScanTarget;
  setScanTarget: (target: QuickCountScanTarget) => void;
  requestFieldSnap: (target: QuickCountScanTarget) => void;
  clearTargetScan: () => void;
  scannerSectionRef: RefObject<HTMLDivElement | null>;
  scrollToScanner: () => void;
  cameraAvailable: boolean;
  setCameraAvailable: (available: boolean) => void;
};

const QuickCountScannerContext = createContext<
  QuickCountScannerContextValue | undefined
>(undefined);

export function QuickCountScannerProvider({
  children,
  scanTarget,
  setScanTarget,
  cameraAvailable,
  setCameraAvailable
}: Readonly<{
  children: ReactNode;
  scanTarget: QuickCountScanTarget;
  setScanTarget: (target: QuickCountScanTarget) => void;
  cameraAvailable: boolean;
  setCameraAvailable: (available: boolean) => void;
}>) {
  const scannerSectionRef = useRef<HTMLDivElement>(null);

  const scrollToScanner = useCallback(() => {
    scannerSectionRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  }, []);

  const requestFieldScan = useCallback(
    (target: QuickCountScanTarget) => {
      setScanTarget(target);
      scrollToScanner();
    },
    [scrollToScanner, setScanTarget]
  );

  const clearTargetScan = useCallback(() => {
    setScanTarget('placard');
  }, [setScanTarget]);

  const value = useMemo(
    (): QuickCountScannerContextValue => ({
      scanTarget,
      setScanTarget,
      requestFieldSnap: requestFieldScan,
      clearTargetScan,
      scannerSectionRef,
      scrollToScanner,
      cameraAvailable,
      setCameraAvailable
    }),
    [
      scanTarget,
      setScanTarget,
      requestFieldScan,
      clearTargetScan,
      cameraAvailable,
      setCameraAvailable
    ]
  );

  return (
    <QuickCountScannerContext.Provider value={value}>
      {children}
    </QuickCountScannerContext.Provider>
  );
}

export function useQuickCountScanner(): QuickCountScannerContextValue {
  const ctx = useContext(QuickCountScannerContext);
  if (!ctx) {
    throw new Error('useQuickCountScanner must be used within provider');
  }
  return ctx;
}
