import { Box } from '@mantine/core';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef
} from 'react';

export type QuickCountCameraHandle = {
  takeSnapBlob: () => Promise<Blob | null>;
};

type QuickCountCameraPreviewProps = {
  autoStart?: boolean;
  resetKey?: number;
  onAvailabilityChange?: (available: boolean) => void;
};

async function snapFromVideo(video: HTMLVideoElement): Promise<Blob | null> {
  const stream = video.srcObject as MediaStream | null;
  const track = stream?.getVideoTracks()[0];
  if (track && 'ImageCapture' in window) {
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
      return await capture.takePhoto();
    } catch {
      // canvas fallback below
    }
  }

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
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.92);
  });
}

export const QuickCountCameraPreview = forwardRef<
  QuickCountCameraHandle,
  QuickCountCameraPreviewProps
>(function QuickCountCameraPreview(
  { autoStart = true, resetKey = 0, onAvailabilityChange },
  ref
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startStream = useCallback(async () => {
    if (!videoRef.current) {
      return;
    }
    stopStream();
    try {
      const videoConstraints: MediaTrackConstraints = {
        facingMode: { ideal: 'environment' },
        width: { ideal: 3840 },
        height: { ideal: 2160 },
        // @ts-expect-error focusMode is not in all TS lib versions
        advanced: [{ focusMode: 'continuous' }]
      };

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false
      });
      streamRef.current = stream;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      onAvailabilityChange?.(true);
    } catch {
      onAvailabilityChange?.(false);
    }
  }, [onAvailabilityChange, stopStream]);

  useEffect(() => {
    if (autoStart) {
      void startStream();
    }
    return () => stopStream();
  }, [autoStart, startStream, stopStream, resetKey]);

  useImperativeHandle(
    ref,
    () => ({
      takeSnapBlob: async () => {
        const video = videoRef.current;
        if (!video || video.videoWidth <= 0) {
          return null;
        }
        return snapFromVideo(video);
      }
    }),
    []
  );

  return (
    <Box
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '16 / 9',
        background: 'var(--mantine-color-dark-6)',
        borderRadius: 'var(--mantine-radius-sm)',
        overflow: 'hidden'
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
          objectFit: 'cover'
        }}
      />
    </Box>
  );
});
