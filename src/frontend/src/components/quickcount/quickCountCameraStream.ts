/** Target / minimum negotiated camera resolution for placard OCR. */
export const TARGET_CAPTURE_WIDTH = 1920;
export const TARGET_CAPTURE_HEIGHT = 1920;
export const MIN_CAPTURE_LONG_EDGE = 1280;

export function videoConstraintsForPlacardCapture(): MediaTrackConstraints {
  return {
    facingMode: { ideal: 'environment' },
    width: { ideal: TARGET_CAPTURE_WIDTH, min: MIN_CAPTURE_LONG_EDGE },
    height: { ideal: TARGET_CAPTURE_HEIGHT, min: MIN_CAPTURE_LONG_EDGE },
    aspectRatio: { ideal: 1 }
  };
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
  const settings = track.getSettings();
  return {
    width: settings.width ?? 0,
    height: settings.height ?? 0
  };
}
