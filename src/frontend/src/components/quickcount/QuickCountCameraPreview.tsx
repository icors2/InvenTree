import { t } from '@lingui/core/macro';
import { Box, Button, Stack, Text } from '@mantine/core';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from 'react';

import {
  applyHighResVideoConstraints,
  getPlacardCaptureMediaStream,
  meetsMinCaptureResolution
} from './quickCountCameraStream';
import { preferPreviewCanvasSnap } from './quickCountCaptureEnv';
import { PLACARD_UPLOAD_JPEG_QUALITY } from './quickCountPlacardImage';
import { mergeQuickCountSnapClientMeta } from './quickCountSnapClientMeta';
import { type SnapCapturePath, logSnapDebug } from './quickCountSnapDebug';
import {
  captureVideoFrameSquareCoverJpeg,
  isVideoPresentable,
  squareCoverCaptureSide,
  waitForNextPresentedFrame
} from './quickCountVideoFrame';

function previewErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    const name = String((error as { name: unknown }).name);
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return t`Camera access was blocked. Allow camera permission in your browser settings, then tap Retry.`;
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return t`No camera was found on this device. Connect a camera or use another input, then tap Retry.`;
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return t`The camera is in use by another app or could not start. Close other apps using the camera, then tap Retry.`;
    }
    if (
      name === 'OverconstrainedError' ||
      name === 'ConstraintNotSatisfiedError'
    ) {
      return t`This camera could not match the requested settings. Tap Retry to try again with basic video.`;
    }
  }
  return t`Could not start the camera preview. Check permission and connection, then tap Retry.`;
}

async function configureVideoTrack(track: MediaStreamTrack): Promise<void> {
  const { width, height } = await applyHighResVideoConstraints(track);
  logSnapDebug('track_constraints_applied', {
    trackWidth: width,
    trackHeight: height,
    meetsMin: meetsMinCaptureResolution(width, height),
    settings: track.getSettings()
  });
}

export type QuickCountCameraHandle = {
  takeSnapBlob: () => Promise<Blob | null>;
  stopPreview: () => void;
  startPreview: () => Promise<boolean>;
  resumeLivePreview: () => Promise<boolean>;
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

function waitForVideoDimensions(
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
      resolve(video.videoWidth > 0 && video.readyState >= 2);
    };
    video.addEventListener('loadeddata', done, { once: true });
    video.addEventListener('playing', done, { once: true });
  });
}

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function liveTrack(stream: MediaStream | null): MediaStreamTrack | undefined {
  return stream?.getVideoTracks().find((track) => track.readyState === 'live');
}

async function bindStreamToVideo(
  video: HTMLVideoElement,
  stream: MediaStream
): Promise<boolean> {
  if (video.srcObject !== stream) {
    video.srcObject = stream;
  }
  try {
    await video.play();
  } catch {
    logSnapDebug('video_play_failed');
    return false;
  }
  return waitForVideoDimensions(video, 8000);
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
  const startInFlightRef = useRef<Promise<boolean> | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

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

  const startPreviewBody = useCallback(async (): Promise<boolean> => {
    if (!videoRef.current) {
      return false;
    }
    const existing = liveTrack(streamRef.current);
    if (existing && streamRef.current) {
      const ok = await bindStreamToVideo(videoRef.current, streamRef.current);
      if (ok) {
        setPreviewError(null);
      }
      onAvailabilityChange?.(true);
      setReady(ok);
      return ok;
    }
    stopPreview();
    setPreviewError(null);
    try {
      const stream = await getPlacardCaptureMediaStream((constraints) =>
        navigator.mediaDevices.getUserMedia(constraints)
      );
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        await configureVideoTrack(track);
      }
      const ok = await bindStreamToVideo(videoRef.current, stream);
      logSnapDebug('preview_started', {
        ok,
        iosCanvas: preferPreviewCanvasSnap(),
        trackState: track?.readyState,
        videoWidth: videoRef.current.videoWidth,
        videoHeight: videoRef.current.videoHeight,
        meetsMinCapture: meetsMinCaptureResolution(
          videoRef.current.videoWidth,
          videoRef.current.videoHeight
        )
      });
      if (ok) {
        setPreviewError(null);
      } else {
        setPreviewError(
          t`Could not start the camera preview. Check permission and connection, then tap Retry.`
        );
      }
      onAvailabilityChange?.(ok);
      setReady(ok);
      return ok;
    } catch (error) {
      logSnapDebug('preview_failed', { error: String(error) });
      setPreviewError(previewErrorMessage(error));
      onAvailabilityChange?.(false);
      setReady(false);
      return false;
    }
  }, [onAvailabilityChange, setReady, stopPreview]);

  const startPreview = useCallback(async (): Promise<boolean> => {
    if (startInFlightRef.current) {
      return startInFlightRef.current;
    }
    const promise = startPreviewBody();
    startInFlightRef.current = promise;
    try {
      return await promise;
    } finally {
      startInFlightRef.current = null;
    }
  }, [startPreviewBody]);

  const resumeLivePreview = useCallback(async (): Promise<boolean> => {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream || !liveTrack(stream)) {
      return startPreview();
    }
    const track = stream.getVideoTracks()[0];
    if (track) {
      await configureVideoTrack(track);
    }
    const ok = await bindStreamToVideo(video, stream);
    await waitForNextPresentedFrame(video, 4000);
    onAvailabilityChange?.(true);
    setReady(ok && isVideoPresentable(video));
    logSnapDebug('preview_resumed', {
      ok,
      hidden,
      width: video.videoWidth,
      height: video.videoHeight
    });
    return ok;
  }, [hidden, onAvailabilityChange, setReady, startPreview]);

  useEffect(() => {
    if (!autoStart) {
      return () => stopPreview();
    }
    void startPreview();
    return () => stopPreview();
  }, [autoStart, resetKey, startPreview, stopPreview]);

  const wasHiddenRef = useRef(hidden);
  useEffect(() => {
    const wasHidden = wasHiddenRef.current;
    wasHiddenRef.current = hidden;
    if (wasHidden && !hidden && autoStart) {
      void resumeLivePreview();
    }
  }, [autoStart, hidden, resumeLivePreview]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') {
        logSnapDebug('visibility_reacquire_preview');
        void startPreview();
      } else {
        void resumeLivePreview();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [resumeLivePreview, startPreview]);

  const ensurePreviewReady = useCallback(
    async (timeoutMs = 12_000): Promise<boolean> => {
      const video = videoRef.current;
      if (video && liveTrack(streamRef.current) && isVideoPresentable(video)) {
        return true;
      }
      const started = await startPreview();
      if (!started || !videoRef.current) {
        return false;
      }
      return waitForVideoDimensions(videoRef.current, timeoutMs);
    },
    [startPreview]
  );

  useImperativeHandle(
    ref,
    () => ({
      stopPreview,
      startPreview,
      resumeLivePreview,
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
        } else if (streamRef.current) {
          await bindStreamToVideo(video, streamRef.current);
        }

        const frameOk = await waitForNextPresentedFrame(video, 5000);
        if (!frameOk || !isVideoPresentable(video)) {
          logSnapDebug('take_snap_video_not_ready', {
            readyState: video.readyState,
            paused: video.paused,
            width: video.videoWidth,
            height: video.videoHeight
          });
          return null;
        }

        const path: SnapCapturePath = 'preview_canvas';
        const captureSide = squareCoverCaptureSide(
          video.videoWidth,
          video.videoHeight
        );
        const canvasBlob = await captureVideoFrameSquareCoverJpeg(
          video,
          PLACARD_UPLOAD_JPEG_QUALITY
        );
        if (canvasBlob) {
          const snapTrack = streamRef.current?.getVideoTracks()[0];
          const settings = snapTrack?.getSettings();
          const snapMeta = {
            path,
            bytes: canvasBlob.size,
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight,
            captureWidth: captureSide,
            captureHeight: captureSide,
            squareCover: true,
            trackWidth: settings?.width,
            trackHeight: settings?.height,
            meetsMinCapture: meetsMinCaptureResolution(
              captureSide,
              captureSide
            ),
            currentTime: video.currentTime
          };
          logSnapDebug('take_snap_ok', snapMeta);
          mergeQuickCountSnapClientMeta(snapMeta);
        } else {
          logSnapDebug('take_snap_failed', { path });
        }
        return canvasBlob;
      }
    }),
    [ensurePreviewReady, resumeLivePreview, startPreview, stopPreview]
  );

  return (
    <Box
      style={{
        position: hidden ? 'absolute' : 'relative',
        left: hidden ? -10_000 : undefined,
        width: hidden ? 1 : '100%',
        height: hidden ? 1 : undefined,
        aspectRatio: hidden ? undefined : '1 / 1',
        background: 'var(--mantine-color-dark-6)',
        borderRadius: hidden ? 0 : 'var(--mantine-radius-sm)',
        overflow: 'hidden',
        visibility: hidden ? 'hidden' : 'visible',
        pointerEvents: hidden ? 'none' : 'auto'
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
          opacity: previewReady ? 1 : 0.35,
          background: 'var(--mantine-color-dark-8)'
        }}
      />
      {!previewReady && previewError && !hidden ? (
        <Stack
          align='center'
          justify='center'
          gap='sm'
          p='md'
          style={{
            position: 'absolute',
            inset: 0,
            background:
              'color-mix(in srgb, var(--mantine-color-dark-8) 88%, transparent)',
            textAlign: 'center'
          }}
        >
          <Text size='sm' c='dimmed'>
            {previewError}
          </Text>
          <Button
            type='button'
            size='sm'
            variant='light'
            onClick={() => void startPreview()}
          >
            {t`Retry`}
          </Button>
        </Stack>
      ) : null}
    </Box>
  );
});
