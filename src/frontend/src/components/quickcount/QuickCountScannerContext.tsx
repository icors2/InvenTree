import {
  type ReactNode,
  type RefObject,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef
} from 'react';

export type QuickCountScanTarget = 'placard' | 'location' | 'order' | 'qty';

export type QuickCountScannerContextValue = {
  scanTarget: QuickCountScanTarget;
  requestTargetScan: (target: QuickCountScanTarget) => void;
  clearTargetScan: () => void;
  scannerSectionRef: RefObject<HTMLDivElement | null>;
  scrollToScanner: () => void;
  cameraAvailable: boolean;
  setCameraAvailable: (available: boolean) => void;
  /** Hidden file OCR when camera unsupported */
  triggerQtyPhotoFallback: () => void;
};

const QuickCountScannerContext = createContext<
  QuickCountScannerContextValue | undefined
>(undefined);

export function QuickCountScannerProvider({
  children,
  scanTarget,
  setScanTarget,
  cameraAvailable,
  setCameraAvailable,
  onQtyPhotoFallback
}: Readonly<{
  children: ReactNode;
  scanTarget: QuickCountScanTarget;
  setScanTarget: (target: QuickCountScanTarget) => void;
  cameraAvailable: boolean;
  setCameraAvailable: (available: boolean) => void;
  onQtyPhotoFallback: () => void;
}>) {
  const scannerSectionRef = useRef<HTMLDivElement>(null);

  const scrollToScanner = useCallback(() => {
    scannerSectionRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  }, []);

  const requestTargetScan = useCallback(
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
      requestTargetScan,
      clearTargetScan,
      scannerSectionRef,
      scrollToScanner,
      cameraAvailable,
      setCameraAvailable,
      triggerQtyPhotoFallback: onQtyPhotoFallback
    }),
    [
      scanTarget,
      requestTargetScan,
      clearTargetScan,
      cameraAvailable,
      setCameraAvailable,
      onQtyPhotoFallback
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
