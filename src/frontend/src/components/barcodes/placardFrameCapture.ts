const PLACARD_JPEG_MAX_EDGE = 1600;
const PLACARD_JPEG_QUALITY = 0.85;
const LEGACY_READER_ID = 'reader';

export function findPlacardCameraVideo(
  nativeVideo: HTMLVideoElement | null
): HTMLVideoElement | null {
  if (
    nativeVideo &&
    nativeVideo.readyState >= 2 &&
    nativeVideo.videoWidth > 0
  ) {
    return nativeVideo;
  }
  const legacy = document.querySelector<HTMLVideoElement>(
    `#${LEGACY_READER_ID} video`
  );
  if (legacy && legacy.readyState >= 2 && legacy.videoWidth > 0) {
    return legacy;
  }
  return null;
}

export async function captureVideoFrameJpeg(
  video: HTMLVideoElement,
  maxEdge: number = PLACARD_JPEG_MAX_EDGE,
  minEdgeForUpscale = 0
): Promise<Blob | null> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) {
    return null;
  }

  const longest = Math.max(width, height);
  let scale = Math.min(1, maxEdge / longest);
  if (minEdgeForUpscale > 0 && longest < minEdgeForUpscale) {
    scale = Math.max(scale, minEdgeForUpscale / longest);
  }
  scale = Math.min(scale, maxEdge / longest);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));

  const context = canvas.getContext('2d');
  if (!context) {
    return null;
  }

  context.drawImage(video, 0, 0, canvas.width, canvas.height);

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', PLACARD_JPEG_QUALITY);
  });
}

export async function capturePlacardCameraFrame(
  nativeVideo: HTMLVideoElement | null,
  forOcr = false
): Promise<Blob | null> {
  const video = findPlacardCameraVideo(nativeVideo);
  if (!video) {
    return null;
  }
  return captureVideoFrameJpeg(video, PLACARD_JPEG_MAX_EDGE, forOcr ? 1200 : 0);
}
