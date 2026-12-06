import { Box } from '@mantine/core';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from 'react';

import {
  canTryImageCaptureOnLiveTrack,
  preferPreviewCanvasSnap
} from './quickCountCaptureEnv';
import { type SnapCapturePath, logSnapDebug } from './quickCountSnapDebug';

const PREVIEW_WIDTH = 1280;
const PREVIEW_HEIGHT = 720;

export type QuickCountCameraHandle = {
  takeSnapBlob: () => Promise<Blob | null>;
  stopPreview: () => void;
  startPreview: () => Promise<boolean>;
  ensurePreviewReady: (timeoutMs?: number) => Promise<boolean>;
  isPreviewReady: () => boolean;
  hasLiveTrack: () => boolean;
};

type QuickCountCameraPreviewProps = {
  autoStart?: boolean;
  resetKey?: number;
  hidden?: boolean;
  onAvailabilityChange?: (available: boolean) => void;
  onPreviewReadyChange?: (ready: boolean) => void;
};

function waitForVideoFrame(
  video: HTMLVideoElement,
  timeoutMs = 5000
): Promise<boolean> {
  if (video.videoWidth > 0 && video.readyState >= 2) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(false), timeoutMs);
    const done = () => {
      window.clearTimeout(timer);
      resolve(video.videoWidth > 0);
    };
    video.addEventListener('loadeddata', done, { once: true });
  });
}

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function liveTrack(stream: MediaStream | null): MediaStreamTrack | undefined {
  return stream?.getVideoTracks().find((track) => track.readyState === 'live');
}

async function blobFromVideoElement(
  video: HTMLVideoElement,
  path: SnapCapturePath
): Promise<Blob | null> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }
  ctx.drawImage(video, 0, 0, width, height);
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        logSnapDebug('canvas_capture', {
          path,
          width,
          height,
          bytes: blob?.size ?? 0
        });
        resolve(blob);
      },
      'image/jpeg',
      0.9
    );
  });
}

async function snapTrackWithImageCapture(
  track: MediaStreamTrack,
  path: SnapCapturePath
): Promise<Blob | null> {
  try {
    const ImageCaptureCtor = (
      window as unknown as {
        ImageCapture: new (
          t: MediaStreamTrack
        ) => {
          takePhoto: () => Promise<Blob>;
        };
      }
    ).ImageCapture;
    const capture = new ImageCaptureCtor(track);
    const blob = await capture.takePhoto();
    logSnapDebug('image_capture', { path, bytes: blob.size });
    return blob;
  } catch (error) {
    logSnapDebug('image_capture_failed', {
      path,
      error: String(error)
    });
    return null;
  }
}

export const QuickCountCameraPreview = forwardRef<
  QuickCountCameraHandle,
  QuickCountCameraPreviewProps
>(function QuickCountCameraPreview(
  {
    autoStart = true,
    resetKey = 0,
    hidden = false,
    onAvailabilityChange,
    onPreviewReadyChange
  },
  ref
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewReadyRef = useRef(false);
  const [previewReady, setPreviewReady] = useState(false);

  const setReady = useCallback(
    (ready: boolean) => {
      previewReadyRef.current = ready;
      setPreviewReady(ready);
      onPreviewReadyChange?.(ready);
    },
    [onPreviewReadyChange]
  );

  const stopPreview = useCallback(() => {
    stopStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setReady(false);
    logSnapDebug('preview_stopped');
  }, [setReady]);

  const startPreview = useCallback(async (): Promise<boolean> => {
    if (!videoRef.current) {
      return false;
    }
    const existing = liveTrack(streamRef.current);
    if (existing) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        await videoRef.current.play().catch(() => undefined);
      }
      const ready = await waitForVideoFrame(videoRef.current, 8000);
      onAvailabilityChange?.(true);
      setReady(ready);
      return ready;
    }
    stopPreview();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: PREVIEW_WIDTH },
          height: { ideal: PREVIEW_HEIGHT }
        },
        audio: false
      });
      streamRef.current = stream;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      const ready = await waitForVideoFrame(videoRef.current);
      const track = stream.getVideoTracks()[0];
      logSnapDebug('preview_started', {
        ready,
        iosCanvas: preferPreviewCanvasSnap(),
        trackState: track?.readyState,
        width: videoRef.current.videoWidth,
        height: videoRef.current.videoHeight
      });
      onAvailabilityChange?.(true);
      setReady(ready);
      return ready;
    } catch (error) {
      logSnapDebug('preview_failed', { error: String(error) });
      onAvailabilityChange?.(false);
      setReady(false);
      return false;
    }
  }, [onAvailabilityChange, setReady, stopPreview]);

  useEffect(() => {
    if (autoStart) {
      void startPreview();
    }
    return () => stopPreview();
  }, [autoStart, startPreview, stopPreview, resetKey]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') {
        logSnapDebug('visibility_reacquire_preview');
        void startPreview();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [startPreview]);

  const ensurePreviewReady = useCallback(
    async (timeoutMs = 12_000): Promise<boolean> => {
      if (liveTrack(streamRef.current) && previewReadyRef.current) {
        return true;
      }
      const started = await startPreview();
      if (!started || !videoRef.current) {
        return false;
      }
      return waitForVideoFrame(videoRef.current, timeoutMs);
    },
    [startPreview]
  );

  useImperativeHandle(
    ref,
    () => ({
      stopPreview,
      startPreview,
      ensurePreviewReady,
      hasLiveTrack: () => Boolean(liveTrack(streamRef.current)),
      isPreviewReady: () => previewReadyRef.current,
      takeSnapBlob: async () => {
        const video = videoRef.current;
        if (!video) {
          logSnapDebug('take_snap_no_video');
          return null;
        }

        if (!liveTrack(streamRef.current)) {
          logSnapDebug('take_snap_track_ended_reacquire');
          const ok = await ensurePreviewReady(12_000);
          if (!ok) {
            return null;
          }
        }

        const frameReady = await waitForVideoFrame(video, 3000);
        if (!frameReady) {
          logSnapDebug('take_snap_video_not_ready');
          return null;
        }

        const track = liveTrack(streamRef.current);
        if (canTryImageCaptureOnLiveTrack() && track) {
          const icBlob = await snapTrackWithImageCapture(
            track,
            'preview_image_capture'
          );
          if (icBlob) {
            logSnapDebug('take_snap_ok', {
              path: 'preview_image_capture',
              bytes: icBlob.size
            });
            return icBlob;
          }
        }

        const canvasBlob = await blobFromVideoElement(video, 'preview_canvas');
        if (canvasBlob) {
          logSnapDebug('take_snap_ok', {
            path: 'preview_canvas',
            bytes: canvasBlob.size
          });
        } else {
          logSnapDebug('take_snap_failed', { path: 'preview_canvas' });
        }
        return canvasBlob;
      }
    }),
    [ensurePreviewReady, stopPreview]
  );

  return (
    <Box
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '16 / 9',
        background: 'var(--mantine-color-dark-6)',
        borderRadius: 'var(--mantine-radius-sm)',
        overflow: 'hidden',
        display: hidden ? 'none' : 'block'
      }}
    >
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: previewReady ? 1 : 0.35
        }}
      />
    </Box>
  );
});
