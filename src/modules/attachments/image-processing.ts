/**
 * Client-side image preparation.
 *
 * Downscaling before upload keeps storage inside the free tier and makes the
 * page fast on a phone; the thumbnail is produced here too, so no server-side
 * image library is needed (§166, INFRASTRUCTURE §4).
 */

export interface ProcessedImage {
  file: File;
  thumbnail: File | null;
  width: number;
  height: number;
  previewUrl: string;
}

const MAX_EDGE = 1600;
const THUMBNAIL_EDGE = 400;
const QUALITY = 0.82;

function fit(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const largest = Math.max(width, height);
  if (largest <= maxEdge) return { width, height };
  const ratio = maxEdge / largest;
  return { width: Math.round(width * ratio), height: Math.round(height * ratio) };
}

async function toWebp(
  bitmap: ImageBitmap,
  size: { width: number; height: number },
  name: string,
): Promise<File | null> {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;

  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(bitmap, 0, 0, size.width, size.height);

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/webp', QUALITY);
  });

  if (!blob) return null;
  // Safari has no WebP encoder: it ignores the requested type and hands back
  // a PNG. Labelling that PNG "image/webp" made every upload from an iPhone
  // fail the server's magic-byte check. The file says what it really is.
  const type = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png';
  const extension = type === 'image/webp' ? 'webp' : type === 'image/jpeg' ? 'jpg' : 'png';
  return new File([blob], name.replace(/\.webp$/, `.${extension}`), { type });
}

/**
 * Returns the file to upload plus its thumbnail. Falls back to the original
 * file whenever the browser cannot do the conversion.
 */
export async function processImage(file: File): Promise<ProcessedImage> {
  const previewUrl = URL.createObjectURL(file);

  try {
    const bitmap = await createImageBitmap(file);
    const full = fit(bitmap.width, bitmap.height, MAX_EDGE);
    const small = fit(bitmap.width, bitmap.height, THUMBNAIL_EDGE);

    const [main, thumbnail] = await Promise.all([
      toWebp(bitmap, full, 'imagen.webp'),
      toWebp(bitmap, small, 'miniatura.webp'),
    ]);
    bitmap.close();

    if (!main) {
      return { file, thumbnail: null, width: 0, height: 0, previewUrl };
    }

    return { file: main, thumbnail, width: full.width, height: full.height, previewUrl };
  } catch {
    return { file, thumbnail: null, width: 0, height: 0, previewUrl };
  }
}

export const ACCEPTED_INPUT = 'image/png,image/jpeg,image/webp,application/pdf';
/** One limit for the picker, the action and the message that names it. */
export const MAX_UPLOAD_MEGABYTES = 10;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MEGABYTES * 1024 * 1024;
