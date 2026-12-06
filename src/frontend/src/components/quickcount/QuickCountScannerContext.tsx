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
  /** iPad native camera file capture when getUserMedia is unavailable */
  triggerPhotoFallback: (target: QuickCountScanTarget) => void;
  fileSnapRequestId: number;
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
  const [fileSnapRequestId, setFileSnapRequestId] = useState(0);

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

  const triggerPhotoFallback = useCallback(
    (target: QuickCountScanTarget) => {
      setScanTarget(target);
      scrollToScanner();
      setFileSnapRequestId((id) => id + 1);
    },
    [scrollToScanner, setScanTarget]
  );

  const value = useMemo(
    (): QuickCountScannerContextValue => ({
      scanTarget,
      snapRequestId,
      requestFieldSnap,
      clearTargetScan,
      scannerSectionRef,
      scrollToScanner,
      cameraAvailable,
      setCameraAvailable,
      triggerPhotoFallback,
      fileSnapRequestId
    }),
    [
      scanTarget,
      snapRequestId,
      requestFieldSnap,
      clearTargetScan,
      cameraAvailable,
      setCameraAvailable,
      triggerPhotoFallback,
      fileSnapRequestId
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
