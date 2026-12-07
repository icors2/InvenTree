/** JPEG quality for read-placard uploads (native resolution, no client resize). */
export const PLACARD_UPLOAD_JPEG_QUALITY = 0.95;

/** Upload uses source pixel dimensions (scale 1). Kept for unit guards. */
export function placardUploadOutputSize(
  srcW: number,
  srcH: number
): { width: number; height: number; scale: number } {
  return { width: srcW, height: srcH, scale: 1 };
}

export async function blobToImageBitmap(
  blob: Blob
): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob);
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function preparePlacardUploadJpeg(
  source: Blob
): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await blobToImageBitmap(source);
  const srcW =
    'width' in bitmap
      ? bitmap.width
      : (bitmap as HTMLImageElement).naturalWidth;
  const srcH =
    'height' in bitmap
      ? bitmap.height
      : (bitmap as HTMLImageElement).naturalHeight;

  const { width, height } = placardUploadOutputSize(srcW, srcH);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { blob: source, width: srcW, height: srcH };
  }

  ctx.drawImage(bitmap as CanvasImageSource, 0, 0, width, height);
  if ('close' in bitmap && typeof bitmap.close === 'function') {
    bitmap.close();
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) {
          resolve(result);
        } else {
          reject(new Error('jpeg encode failed'));
        }
      },
      'image/jpeg',
      PLACARD_UPLOAD_JPEG_QUALITY
    );
  });

  return { blob, width, height };
}

export type NormalizedRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

/** Map a display-space drag rect to normalized coords on the upload image. */
export function displayRectToNormalized(
  rect: { x: number; y: number; w: number; h: number },
  displaySize: { width: number; height: number },
  imageSize: { width: number; height: number }
): NormalizedRect {
  const scale = Math.min(
    displaySize.width / imageSize.width,
    displaySize.height / imageSize.height
  );
  const drawnW = imageSize.width * scale;
  const drawnH = imageSize.height * scale;
  const offsetX = (displaySize.width - drawnW) / 2;
  const offsetY = (displaySize.height - drawnH) / 2;

  const x1 = (rect.x - offsetX) / drawnW;
  const y1 = (rect.y - offsetY) / drawnH;
  const x2 = (rect.x + rect.w - offsetX) / drawnW;
  const y2 = (rect.y + rect.h - offsetY) / drawnH;

  return {
    left: Math.max(0, Math.min(1, x1)),
    top: Math.max(0, Math.min(1, y1)),
    right: Math.max(0, Math.min(1, x2)),
    bottom: Math.max(0, Math.min(1, y2))
  };
}
