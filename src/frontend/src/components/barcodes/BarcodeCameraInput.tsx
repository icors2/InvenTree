import { t } from '@lingui/core/macro';
import {
  ActionIcon,
  Box,
  Container,
  Group,
  Select,
  Stack,
  Tooltip
} from '@mantine/core';
import { useDocumentVisibility, useLocalStorage } from '@mantine/hooks';
import { showNotification } from '@mantine/notifications';
import {
  IconBulb,
  IconBulbOff,
  IconCamera,
  IconPlayerPlayFilled,
  IconPlayerStopFilled,
  IconX
} from '@tabler/icons-react';
import {
  type CameraDevice,
  Html5Qrcode,
  Html5QrcodeScannerState
} from 'html5-qrcode';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from 'react';
import Expand from '../items/Expand';
import type { BarcodeInputProps } from './BarcodeInput';
import {
  BARCODE_HTML5_READER_ELEMENT_ID,
  hideHtml5QrcodeScannerPausedOverlay
} from './barcodeCameraInputReader';
import {
  captureVideoFullFrameAtNativeResolution,
  captureVideoRegionAtNativeResolution,
  computeLegacyQrBoxDimensions,
  computeLegacyShadedQrRegion,
  legacyFormatsForMode,
  legacyFullResIntervalMs,
  shouldRunLegacyFullFrameFallback
} from './legacyHtml5QrcodeFullResScan';
import {
  createLegacyZxingDecoder,
  decodeCanvasWithOptionalFlip
} from './legacyHtml5QrcodeZxingDecoder';
import {
  capturePlacardCameraFrame,
  findPlacardCameraVideo
} from './placardFrameCapture';

/*
 * Native browser barcode detection (Shape Detection API).
 *
 * Backed by the OS / hardware-accelerated decoder (Android ML Kit / Google
 * Play Services, macOS Vision, Windows platform decoder) and therefore much
 * faster and far more robust to poor lighting, blur and small codes than the
 * pure-JS `html5-qrcode` fallback (which decodes in software on the CPU).
 *
 * We always prefer the native detector when available and only fall back to
 * `html5-qrcode` for browsers that do not implement the Shape Detection API
 * (e.g. Firefox, iOS Safari).
 */
interface NativeDetectedBarcode {
  rawValue: string;
  format: string;
  boundingBox: DOMRectReadOnly;
  cornerPoints: { x: number; y: number }[];
}

interface NativeBarcodeDetector {
  detect(source: CanvasImageSource): Promise<NativeDetectedBarcode[]>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: {
      formats?: string[];
    }) => NativeBarcodeDetector;
  }
}

// Interval between native detection attempts. Native decoding is hardware
// accelerated and detection runs over the full frame (no aiming box), so this
// feels much faster than the legacy 10fps software loop while staying gentle
// on the CPU.
const NATIVE_DETECT_INTERVAL_MS = 100;

function legacyStopErrorMessage(err: unknown): string {
  return typeof err === 'string' ? err : String(err);
}

function isBenignLegacyScannerStopError(message: string): boolean {
  return /not running or paused/i.test(message);
}

function isLegacyScannerActive(scanner: Html5Qrcode): boolean {
  const state = scanner.getState?.();
  return (
    state === Html5QrcodeScannerState.SCANNING ||
    state === Html5QrcodeScannerState.PAUSED
  );
}

async function stopLegacyScannerSafely(
  scanner: Html5Qrcode | null | undefined
): Promise<void> {
  if (!scanner || !isLegacyScannerActive(scanner)) {
    return;
  }
  try {
    await scanner.stop();
  } catch (err) {
    const message = legacyStopErrorMessage(err);
    if (!isBenignLegacyScannerStopError(message)) {
      console.warn(`Legacy scanner stop error = ${message}`);
    }
  }
}

function getNativeDetector(): NativeBarcodeDetector | null {
  try {
    if (typeof window === 'undefined' || !('BarcodeDetector' in window)) {
      return null;
    }
    const Detector = window.BarcodeDetector;
    if (!Detector) return null;
    // Do not pass an explicit format list: the browser then detects every
    // format it supports. Passing a list that includes an unsupported format
    // throws in some browsers, which would silently disable native scanning.
    return new Detector();
  } catch {
    return null;
  }
}

const PLACARD_OCR_MAX_ATTEMPTS = 12;
const PLACARD_OCR_START_DELAY_MS = 1500;

export type BarcodeCameraHandle = {
  captureOcrFrame: () => Promise<Blob | null>;
};

const BarcodeCameraInput = forwardRef<BarcodeCameraHandle, BarcodeInputProps>(
  function BarcodeCameraInput(
    {
      onScan,
      onMultiScan,
      collectWindowMs = 0,
      placardScanMode = false,
      onPlacardOcrFrame,
      analysisActive = true,
      autoStartCamera = false,
      continuousBarcodeAccumulation = false,
      deferPlacardOcrToParent = false,
      sessionResetKey,
      onCameraAvailabilityChange
    },
    ref
  ) {
    const nativeDetectorRef = useRef<NativeBarcodeDetector | null>(null);
    const [useNative, setUseNative] = useState(false);

    const [camId, setCamId] = useLocalStorage<CameraDevice | null>({
      key: 'camId',
      defaultValue: null
    });
    const [cameras, setCameras] = useState<any[]>([]);
    const [cameraValue, setCameraValue] = useState<string | null>(null);
    const [scanningEnabled, setScanningEnabled] = useState<boolean>(false);
    const [torchSupported, setTorchSupported] = useState<boolean>(false);
    const [torchOn, setTorchOn] = useState<boolean>(false);
    const [wasAutoPaused, setWasAutoPaused] = useState<boolean>(false);
    const documentState = useDocumentVisibility();

    const videoRef = useRef<HTMLVideoElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const detectTimerRef = useRef<number | null>(null);
    const detectingRef = useRef<boolean>(false);
    const lastValueRef = useRef<string>('');
    const collectPendingRef = useRef<Set<string>>(new Set());
    const collectTimerRef = useRef<number | null>(null);
    const placardOcrAttemptsRef = useRef(0);
    const placardOcrStartTimerRef = useRef<number | null>(null);
    const sessionBarcodeSetRef = useRef<Set<string>>(new Set());
    const autoStartAttemptedRef = useRef(false);
    const componentMountedRef = useRef(true);
    const legacyStartInFlightRef = useRef(false);
    const legacyDetectTimerRef = useRef<number | null>(null);
    const legacyDetectingRef = useRef(false);
    const legacyDecoderRef = useRef<ReturnType<
      typeof createLegacyZxingDecoder
    > | null>(null);
    const legacyTryHarderDecoderRef = useRef<ReturnType<
      typeof createLegacyZxingDecoder
    > | null>(null);
    const legacyDetectTickRef = useRef(0);
    const placardScanModeRef = useRef(placardScanMode);
    const analysisActiveRef = useRef(analysisActive);

    useEffect(() => {
      placardScanModeRef.current = placardScanMode;
    }, [placardScanMode]);

    useEffect(() => {
      analysisActiveRef.current = analysisActive;
    }, [analysisActive]);

    useImperativeHandle(
      ref,
      () => ({
        captureOcrFrame: () => capturePlacardCameraFrame(videoRef.current, true)
      }),
      []
    );

    useEffect(() => {
      if (sessionResetKey) {
        sessionBarcodeSetRef.current.clear();
      }
    }, [sessionResetKey]);

    // Legacy software scanner (fallback only)
    const legacyScannerRef = useRef<Html5Qrcode | null>(null);

    // Detect native support + load camera list once
    useEffect(() => {
      const detector = getNativeDetector();
      nativeDetectorRef.current = detector;
      setUseNative(detector !== null);

      if (!detector) {
        const legacyFormats = legacyFormatsForMode(placardScanMode);
        legacyDecoderRef.current = createLegacyZxingDecoder(
          legacyFormats,
          false
        );
        legacyTryHarderDecoderRef.current = createLegacyZxingDecoder(
          legacyFormats,
          true
        );
        legacyScannerRef.current = new Html5Qrcode(
          BARCODE_HTML5_READER_ELEMENT_ID,
          {
            formatsToSupport: legacyFormats,
            useBarCodeDetectorIfSupported: false,
            verbose: false
          }
        );
      }

      Html5Qrcode.getCameras().then((cameraList) => {
        // Some browsers (e.g. Firefox on Linux) can report the same physical
        // camera more than once with an identical deviceId. Mantine's Select
        // throws on duplicate option values, so de-duplicate by id here.
        const devices = (cameraList ?? []).filter(
          (device, index, list) =>
            list.findIndex((other) => other.id === device.id) === index
        );

        if (devices.length) {
          setCameras(devices);

          // Auto-select a camera so the play button is immediately usable,
          // preferring the rear/back camera (better autofocus + resolution).
          if (!camId) {
            const preferred =
              devices.find((device) =>
                /back|rear|environment|后置|后/i.test(device.label || '')
              ) || devices[0];
            setCamId(preferred);
          }
        }
      });
    }, [placardScanMode]);

    useEffect(() => {
      return () => {
        if (collectTimerRef.current !== null) {
          window.clearTimeout(collectTimerRef.current);
        }
        if (placardOcrStartTimerRef.current !== null) {
          window.clearTimeout(placardOcrStartTimerRef.current);
        }
      };
    }, []);

    async function capturePlacardOcrFrame() {
      if (deferPlacardOcrToParent || !placardScanMode || !onPlacardOcrFrame) {
        return;
      }
      if (placardOcrAttemptsRef.current >= PLACARD_OCR_MAX_ATTEMPTS) {
        return;
      }
      placardOcrAttemptsRef.current += 1;
      const blob = await capturePlacardCameraFrame(videoRef.current);
      if (blob) {
        onPlacardOcrFrame(blob);
      }
    }

    function schedulePlacardOcrCapture() {
      if (deferPlacardOcrToParent || !placardScanMode || !onPlacardOcrFrame) {
        return;
      }
      if (placardOcrStartTimerRef.current !== null) {
        window.clearTimeout(placardOcrStartTimerRef.current);
      }
      placardOcrStartTimerRef.current = window.setTimeout(() => {
        placardOcrStartTimerRef.current = null;
        void capturePlacardOcrFrame();
      }, PLACARD_OCR_START_DELAY_MS);
    }

    // Set camera value from saved id
    useEffect(() => {
      if (camId) {
        setCameraValue(camId.id);
      }
    }, [camId]);

    useEffect(() => {
      if (
        autoStartCamera &&
        camId &&
        !scanningEnabled &&
        !autoStartAttemptedRef.current
      ) {
        autoStartAttemptedRef.current = true;
        btnStartScanning();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoStartCamera, camId]);

    // Cleanup native resources and legacy scanner on unmount
    useEffect(() => {
      return () => {
        componentMountedRef.current = false;
        legacyStartInFlightRef.current = false;
        if (detectTimerRef.current !== null) {
          window.clearInterval(detectTimerRef.current);
        }
        if (legacyDetectTimerRef.current !== null) {
          window.clearInterval(legacyDetectTimerRef.current);
        }
        streamRef.current?.getTracks().forEach((track) => track.stop());
        void stopLegacyScannerSafely(legacyScannerRef.current);
      };
    }, []);

    // Stop/start when leaving or reentering the page
    useEffect(() => {
      if (scanningEnabled && documentState === 'hidden') {
        btnStopScanning();
        setWasAutoPaused(true);
      } else if (wasAutoPaused && documentState === 'visible') {
        btnStartScanning();
        setWasAutoPaused(false);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [documentState]);

    function flushCollectBuffer() {
      const values = continuousBarcodeAccumulation
        ? [...sessionBarcodeSetRef.current]
        : [...collectPendingRef.current];
      if (!continuousBarcodeAccumulation) {
        collectPendingRef.current.clear();
      }
      collectTimerRef.current = null;
      if (placardScanMode && !deferPlacardOcrToParent) {
        void capturePlacardOcrFrame();
      }
      if (values.length === 0) {
        return;
      }
      lastValueRef.current = values.join('|');
      if (onMultiScan) {
        onMultiScan(values);
        return;
      }
      if (values.length === 1) {
        onScan?.(values[0]);
        return;
      }
      for (const value of values) {
        onScan?.(value);
      }
    }

    function ingestScanValue(value: string) {
      if (!value || !analysisActive) {
        return;
      }

      const windowMs = collectWindowMs > 0 ? collectWindowMs : 0;
      if (continuousBarcodeAccumulation && windowMs > 0) {
        sessionBarcodeSetRef.current.add(value);
        if (collectTimerRef.current !== null) {
          window.clearTimeout(collectTimerRef.current);
        }
        collectTimerRef.current = window.setTimeout(
          flushCollectBuffer,
          windowMs
        );
        return;
      }
      if (windowMs > 0) {
        collectPendingRef.current.add(value);
        if (collectTimerRef.current !== null) {
          window.clearTimeout(collectTimerRef.current);
        }
        collectTimerRef.current = window.setTimeout(
          flushCollectBuffer,
          windowMs
        );
        return;
      }

      if (value === lastValueRef.current) {
        return;
      }
      lastValueRef.current = value;
      onScan?.(value);
    }

    // --- Native (BarcodeDetector) path ---

    async function startNativeScanning(device?: CameraDevice) {
      const target = device ?? camId;
      if (!target || !videoRef.current) return;

      try {
        const constraints: MediaStreamConstraints = {
          video: {
            ...(target.id ? { deviceId: { ideal: target.id } } : {}),
            width: { ideal: 1920 },
            height: { ideal: 1080 }
          },
          audio: false
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        streamRef.current = stream;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as MediaTrackCapabilities & {
            torch?: boolean;
          };
          setTorchSupported(!!caps.torch);
        }

        setScanningEnabled(true);
        setTorchOn(false);
        placardOcrAttemptsRef.current = 0;
        schedulePlacardOcrCapture();
        onCameraAvailabilityChange?.(true);
        startNativeDetectLoop();
      } catch (err) {
        onCameraAvailabilityChange?.(false);
        showNotification({
          title: t`Error while scanning`,
          message: String(err),
          color: 'red',
          icon: <IconX />
        });
      }
    }

    function stopNativeScanning() {
      if (detectTimerRef.current !== null) {
        window.clearInterval(detectTimerRef.current);
        detectTimerRef.current = null;
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setScanningEnabled(false);
      setTorchOn(false);
      setTorchSupported(false);
      if (placardOcrStartTimerRef.current !== null) {
        window.clearTimeout(placardOcrStartTimerRef.current);
        placardOcrStartTimerRef.current = null;
      }
    }

    function startNativeDetectLoop() {
      if (detectTimerRef.current !== null) {
        window.clearInterval(detectTimerRef.current);
      }
      detectTimerRef.current = window.setInterval(() => {
        void detectOnce();
      }, NATIVE_DETECT_INTERVAL_MS);
    }

    async function detectOnce() {
      if (!analysisActive || detectingRef.current) return;
      const detector = nativeDetectorRef.current;
      const video = videoRef.current;
      if (!detector || !video || video.readyState < 2) return;

      detectingRef.current = true;
      try {
        const results = await detector.detect(video);
        if (results?.length) {
          const values = results
            .map((result) => result?.rawValue)
            .filter((value): value is string => !!value);
          for (const value of values) {
            ingestScanValue(value);
          }
        }
      } catch {
        // Per-frame decode failures are expected (e.g. no code currently in view).
      } finally {
        detectingRef.current = false;
      }
    }

    async function toggleTorch() {
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track) return;
      try {
        await track.applyConstraints({
          advanced: [{ torch: !torchOn }]
        } as unknown as MediaTrackConstraints);
        setTorchOn(!torchOn);
      } catch {
        showNotification({
          title: t`Flashlight`,
          message: t`Flashlight control is not supported on this device`,
          color: 'yellow'
        });
      }
    }

    // --- Legacy (html5-qrcode) fallback path ---

    function stopLegacyFullResDetectLoop() {
      if (legacyDetectTimerRef.current !== null) {
        window.clearInterval(legacyDetectTimerRef.current);
        legacyDetectTimerRef.current = null;
      }
      legacyDetectTickRef.current = 0;
    }

    function startLegacyFullResDetectLoop() {
      stopLegacyFullResDetectLoop();
      legacyDetectTimerRef.current = window.setInterval(() => {
        void legacyDetectOnce();
      }, legacyFullResIntervalMs(placardScanModeRef.current));
    }

    async function legacyDetectOnce() {
      if (!analysisActiveRef.current || legacyDetectingRef.current) {
        return;
      }
      const decoder = legacyDecoderRef.current;
      const tryHarderDecoder = legacyTryHarderDecoderRef.current;
      const video = findPlacardCameraVideo(null);
      if (!decoder || !video) {
        return;
      }

      legacyDetectTickRef.current += 1;
      const tick = legacyDetectTickRef.current;
      const useFullFrame = shouldRunLegacyFullFrameFallback(tick);

      const viewfinderWidth = video.clientWidth;
      const viewfinderHeight = video.clientHeight;
      if (!viewfinderWidth || !viewfinderHeight) {
        return;
      }

      const placardMode = placardScanModeRef.current;
      let canvas: HTMLCanvasElement | null;
      let activeDecoder = decoder;

      if (useFullFrame) {
        canvas = captureVideoFullFrameAtNativeResolution(video);
        activeDecoder = tryHarderDecoder ?? decoder;
      } else {
        const qrDimensions = computeLegacyQrBoxDimensions(
          viewfinderWidth,
          viewfinderHeight,
          placardMode
        );
        const regionCss = computeLegacyShadedQrRegion(
          viewfinderWidth,
          viewfinderHeight,
          qrDimensions
        );
        canvas = captureVideoRegionAtNativeResolution(video, regionCss);
      }

      if (!canvas) {
        return;
      }

      legacyDetectingRef.current = true;
      try {
        const decodedText = await decodeCanvasWithOptionalFlip(
          activeDecoder,
          canvas,
          false
        );
        if (decodedText) {
          ingestScanValue(decodedText);
        }
      } finally {
        legacyDetectingRef.current = false;
      }
    }

    function startLegacyScanning(device?: CameraDevice) {
      const target = device ?? camId;
      const scanner = legacyScannerRef.current;
      if (
        !target ||
        !scanner ||
        scanningEnabled ||
        legacyStartInFlightRef.current
      ) {
        return;
      }

      legacyStartInFlightRef.current = true;
      scanner
        .start(
          target.id,
          {
            fps: placardScanMode ? 15 : 10,
            qrbox: placardScanMode
              ? (width, height) => ({
                  width: Math.min(Math.floor(width * 0.95), 920),
                  height: Math.min(Math.floor(height * 0.45), 300)
                })
              : { width: 250, height: 250 },
            aspectRatio: placardScanMode ? 1.777778 : 1.0
          },
          () => {
            // Full-resolution decode runs in legacyDetectOnce(); ignore the
            // downsampled canvas results from html5-qrcode's built-in loop.
          },
          (errorMessage) => {
            if (
              errorMessage !=
              'QR code parse error, error = NotFoundException: No MultiFormat Readers were able to detect the code.'
            ) {
              console.warn(`Code scan error = ${errorMessage}`);
            }
          }
        )
        .then(() => {
          legacyStartInFlightRef.current = false;
          if (!componentMountedRef.current) {
            void stopLegacyScannerSafely(scanner);
            return;
          }
          setScanningEnabled(true);
          placardOcrAttemptsRef.current = 0;
          try {
            // Keep the preview stream active but skip html5-qrcode's downsampled
            // decode loop (see legacyHtml5QrcodeFullResScan.ts).
            scanner.pause(false);
            hideHtml5QrcodeScannerPausedOverlay();
          } catch {
            // Scanner may already be paused; full-res loop is still started.
          }
          hideHtml5QrcodeScannerPausedOverlay();
          startLegacyFullResDetectLoop();
          schedulePlacardOcrCapture();
          onCameraAvailabilityChange?.(true);
        })
        .catch((err: string) => {
          legacyStartInFlightRef.current = false;
          if (!componentMountedRef.current) {
            void stopLegacyScannerSafely(scanner);
            return;
          }
          setScanningEnabled(false);
          onCameraAvailabilityChange?.(false);
          showNotification({
            title: t`Error while scanning`,
            message: err,
            color: 'red',
            icon: <IconX />
          });
        });
    }

    function stopLegacyScanning() {
      const scanner = legacyScannerRef.current;
      legacyStartInFlightRef.current = false;
      stopLegacyFullResDetectLoop();
      setScanningEnabled(false);
      if (placardOcrStartTimerRef.current !== null) {
        window.clearTimeout(placardOcrStartTimerRef.current);
        placardOcrStartTimerRef.current = null;
      }
      if (!scanner || !isLegacyScannerActive(scanner)) {
        return;
      }
      try {
        const stopPromise = scanner.stop();
        stopPromise.catch((err: string) => {
          if (isBenignLegacyScannerStopError(err)) {
            return;
          }
          showNotification({
            title: t`Error while stopping`,
            message: err,
            color: 'red',
            icon: <IconX />
          });
        });
      } catch (err) {
        const message = legacyStopErrorMessage(err);
        if (!isBenignLegacyScannerStopError(message)) {
          showNotification({
            title: t`Error while stopping`,
            message,
            color: 'red',
            icon: <IconX />
          });
        }
      }
    }

    function btnStartScanning() {
      if (useNative) {
        void startNativeScanning();
      } else {
        startLegacyScanning();
      }
    }

    function btnStopScanning() {
      if (useNative) {
        stopNativeScanning();
      } else {
        stopLegacyScanning();
      }
    }

    // Restart when the selected camera changes while scanning
    useEffect(() => {
      if (cameraValue === null || cameraValue === camId?.id) return;
      const cam = cameras.find((camera) => camera.id === cameraValue);
      if (!cam) return;

      const wasScanning = scanningEnabled;
      if (wasScanning) {
        btnStopScanning();
      }
      setCamId(cam);
      if (wasScanning) {
        if (useNative) {
          void startNativeScanning(cam);
        } else {
          startLegacyScanning(cam);
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cameraValue]);

    const placeholder = t`Start scanning by selecting a camera and pressing the play button.`;

    return (
      <Stack gap='xs'>
        <Group gap='xs' preventGrowOverflow>
          <Expand>
            <Select
              leftSection={<IconCamera />}
              value={cameraValue}
              onChange={setCameraValue}
              data={cameras.map((device) => {
                return { value: device.id, label: device.label };
              })}
            />
          </Expand>

          {useNative && scanningEnabled && torchSupported && (
            <Tooltip
              label={torchOn ? t`Turn off flashlight` : t`Turn on flashlight`}
            >
              <ActionIcon
                size='lg'
                variant='transparent'
                color={torchOn ? 'yellow' : 'gray'}
                onClick={() => void toggleTorch()}
                title={torchOn ? t`Turn off flashlight` : t`Turn on flashlight`}
              >
                {torchOn ? <IconBulb /> : <IconBulbOff />}
              </ActionIcon>
            </Tooltip>
          )}

          {scanningEnabled ? (
            <ActionIcon
              size='lg'
              color='red'
              onClick={btnStopScanning}
              title={t`Stop scanning`}
              variant='transparent'
            >
              <IconPlayerStopFilled />
            </ActionIcon>
          ) : (
            <ActionIcon
              size='lg'
              color='green'
              onClick={btnStartScanning}
              title={t`Start scanning`}
              disabled={!camId}
              variant='transparent'
            >
              <IconPlayerPlayFilled />
            </ActionIcon>
          )}
        </Group>

        {useNative ? (
          <Container px={0} w='100%'>
            <video
              ref={videoRef}
              muted
              playsInline
              style={{
                width: '100%',
                borderRadius: 8,
                display: scanningEnabled ? 'block' : 'none'
              }}
            />
            {!scanningEnabled && <div>{placeholder}</div>}
          </Container>
        ) : (
          <Box
            pos='relative'
            w='100%'
            mih={scanningEnabled ? undefined : '4rem'}
          >
            <Container
              px={0}
              id={BARCODE_HTML5_READER_ELEMENT_ID}
              w='100%'
              mih={scanningEnabled ? '300px' : undefined}
            />
            {!scanningEnabled && (
              <Box
                pos='absolute'
                inset={0}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  pointerEvents: 'none'
                }}
              >
                {placeholder}
              </Box>
            )}
          </Box>
        )}
      </Stack>
    );
  }
);

export default BarcodeCameraInput;
