/** Wait for / capture the current frame from a live {@code <video>} preview. */

export type VideoPresentableState = {
  readyState: number;
  paused: boolean;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
};

export function isVideoPresentable(state: VideoPresentableState): boolean {
  return (
    state.videoWidth > 0 &&
    state.videoHeight > 0 &&
    state.readyState >= 2 &&
    !state.paused
  );
}

/**
 * Resolve after the next compositor-presented frame (or currentTime advances).
 * Never resolves true without a dimension-ready, unpaused video.
 */
export async function waitForNextPresentedFrame(
  video: VideoPresentableState & {
    requestVideoFrameCallback?: (callback: () => void) => number;
  },
  timeoutMs = 4000
): Promise<boolean> {
  if (!isVideoPresentable(video)) {
    return false;
  }

  if (typeof video.requestVideoFrameCallback === 'function') {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(false), timeoutMs);
      video.requestVideoFrameCallback!(() => {
        window.clearTimeout(timer);
        resolve(isVideoPresentable(video));
      });
    });
  }

  const startTime = video.currentTime;
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve) => {
    const tick = () => {
      if (isVideoPresentable(video) && video.currentTime > startTime) {
        resolve(true);
        return;
      }
      if (Date.now() >= deadline) {
        resolve(isVideoPresentable(video));
        return;
      }
      window.requestAnimationFrame(tick);
    };
    window.requestAnimationFrame(tick);
  });
}

/** Side length of a center square crop (matches legacy ImageCapture stills). */
export function squareCoverCaptureSide(
  videoWidth: number,
  videoHeight: number
): number {
  return Math.min(videoWidth, videoHeight);
}

/**
 * Capture a square still using CSS {@code object-fit: cover} semantics on the
 * live frame — same framing operators saw with PR #10 preview + ImageCapture.
 */
export async function captureVideoFrameSquareCoverJpeg(
  video: HTMLVideoElement,
  jpegQuality = 0.92
): Promise<Blob | null> {
  const videoWidth = video.videoWidth;
  const videoHeight = video.videoHeight;
  const side = squareCoverCaptureSide(videoWidth, videoHeight);
  if (!side) {
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }

  const scale = Math.max(side / videoWidth, side / videoHeight);
  const drawWidth = videoWidth * scale;
  const drawHeight = videoHeight * scale;
  ctx.drawImage(
    video,
    (side - drawWidth) / 2,
    (side - drawHeight) / 2,
    drawWidth,
    drawHeight
  );

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', jpegQuality);
  });
}
