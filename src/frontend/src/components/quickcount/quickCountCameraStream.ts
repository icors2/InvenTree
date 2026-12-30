/** Target negotiated camera resolution for placard OCR (ideal values only for getUserMedia). */
export const TARGET_CAPTURE_WIDTH = 1920;
export const TARGET_CAPTURE_HEIGHT = 1920;
export const MIN_CAPTURE_LONG_EDGE = 1280;

/** Ideal-only constraints so 1080p/720p webcams still prompt for permission. */
export function videoConstraintsForPlacardCapture(): MediaTrackConstraints {
  return {
    facingMode: { ideal: 'environment' },
    width: { ideal: TARGET_CAPTURE_WIDTH },
    height: { ideal: TARGET_CAPTURE_HEIGHT },
    aspectRatio: { ideal: 1 }
  };
}

function videoConstraintsForPlacardCaptureWithMin(): MediaTrackConstraints {
  return {
    facingMode: { ideal: 'environment' },
    width: { ideal: TARGET_CAPTURE_WIDTH, min: MIN_CAPTURE_LONG_EDGE },
    height: { ideal: TARGET_CAPTURE_HEIGHT, min: MIN_CAPTURE_LONG_EDGE },
    aspectRatio: { ideal: 1 }
  };
}

export const FALLBACK_VIDEO_CONSTRAINTS_ENV: MediaTrackConstraints = {
  facingMode: { ideal: 'environment' }
};

export function isOverconstrainedMediaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const name = 'name' in error ? String((error as { name: unknown }).name) : '';
  return (
    name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError'
  );
}

export type GetUserMediaFn = (
  constraints: MediaStreamConstraints
) => Promise<MediaStream>;

/**
 * Negotiate a camera stream: high-res ideals first, then looser fallbacks on
 * OverconstrainedError only (permission / device errors propagate immediately).
 */
export async function getPlacardCaptureMediaStream(
  getUserMedia: GetUserMediaFn
): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    { video: videoConstraintsForPlacardCapture(), audio: false },
    { video: FALLBACK_VIDEO_CONSTRAINTS_ENV, audio: false },
    { video: true, audio: false }
  ];
  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      return await getUserMedia(constraints);
    } catch (error) {
      lastError = error;
      if (!isOverconstrainedMediaError(error)) {
        throw error;
      }
    }
  }
  throw lastError;
}

export function captureLongEdge(width: number, height: number): number {
  return Math.max(width, height);
}

export function meetsMinCaptureResolution(
  width: number,
  height: number
): boolean {
  return captureLongEdge(width, height) >= MIN_CAPTURE_LONG_EDGE;
}

/** Re-negotiate an existing track when the browser delivered a low-res preview. */
export async function applyHighResVideoConstraints(
  track: MediaStreamTrack
): Promise<{ width: number; height: number }> {
  try {
    await track.applyConstraints(videoConstraintsForPlacardCaptureWithMin());
  } catch {
    try {
      await track.applyConstraints(videoConstraintsForPlacardCapture());
    } catch {
      try {
        await track.applyConstraints({
          width: { ideal: TARGET_CAPTURE_WIDTH },
          height: { ideal: TARGET_CAPTURE_HEIGHT }
        });
      } catch {
        // Use whatever the device negotiated.
      }
    }
  }
  const settings = track.getSettings();
  return {
    width: settings.width ?? 0,
    height: settings.height ?? 0
  };
}
