import {
  type ReactNode,
  type RefObject,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState
} from 'react';

export type QuickCountScanTarget = 'placard' | 'location' | 'order' | 'qty';

export type QuickCountScannerContextValue = {
  scanTarget: QuickCountScanTarget;
  snapRequestId: number;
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
  const [snapRequestId, setSnapRequestId] = useState(0);

  const scrollToScanner = useCallback(() => {
    scannerSectionRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  }, []);

  const requestFieldSnap = useCallback(
    (target: QuickCountScanTarget) => {
      setScanTarget(target);
      scrollToScanner();
      setSnapRequestId((id) => id + 1);
    },
    [scrollToScanner, setScanTarget]
  );

  const clearTargetScan = useCallback(() => {
    setScanTarget('placard');
  }, [setScanTarget]);

  const value = useMemo(
    (): QuickCountScannerContextValue => ({
      scanTarget,
      snapRequestId,
      requestFieldSnap,
      clearTargetScan,
      scannerSectionRef,
      scrollToScanner,
      cameraAvailable,
      setCameraAvailable
    }),
    [
      scanTarget,
      snapRequestId,
      requestFieldSnap,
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
