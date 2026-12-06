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

/** Draw the full video frame (videoWidth × videoHeight) to a JPEG blob. */
export async function captureVideoFrameJpeg(
  video: HTMLVideoElement,
  jpegQuality = 0.92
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
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', jpegQuality);
  });
}
