import { supabase } from './supabase';

/** Public Storage bucket for course covers (migration 016). */
const BUCKET = 'course-covers';
/** Covers are stored at this size (16:9), cropped from the middle of the photo. */
export const COVER_WIDTH = 1280;
export const COVER_HEIGHT = 720;
/** Phone photos can be large; anything bigger is almost certainly not a photo. */
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;

export class CoverError extends Error {
  constructor(public code: 'not_image' | 'too_large' | 'unreadable' | 'upload_failed') {
    super(code);
  }
}

export function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new CoverError('unreadable'));
    };
    img.src = url;
  });
}

export function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Crops the middle 16:9 part of a photo, scales it to 1280x720 and
 * compresses it (WebP, or JPEG where the browser can't write WebP).
 */
export async function prepareCover(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new CoverError('not_image');
  if (file.size > MAX_SOURCE_BYTES) throw new CoverError('too_large');
  const img = await loadImage(file);
  const sw = img.naturalWidth;
  const sh = img.naturalHeight;
  if (!sw || !sh) throw new CoverError('unreadable');

  // Largest 16:9 area in the middle of the photo.
  const target = COVER_WIDTH / COVER_HEIGHT;
  let cw = sw;
  let ch = Math.round(sw / target);
  if (ch > sh) {
    ch = sh;
    cw = Math.round(sh * target);
  }
  const cx = Math.round((sw - cw) / 2);
  const cy = Math.round((sh - ch) / 2);

  // Small photos aren't scaled up.
  const scale = Math.min(1, COVER_WIDTH / cw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cw * scale);
  canvas.height = Math.round(ch * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new CoverError('unreadable');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, cx, cy, cw, ch, 0, 0, canvas.width, canvas.height);

  const webp = await toBlob(canvas, 'image/webp', 0.85);
  if (webp && webp.type === 'image/webp') return webp;
  const jpeg = await toBlob(canvas, 'image/jpeg', 0.86);
  if (!jpeg) throw new CoverError('unreadable');
  return jpeg;
}

/** Storage path of a cover URL from our bucket, or null for other links. */
function pathOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const i = url.indexOf(marker);
  return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length).split('?')[0]);
}

/** Uploads a prepared cover for a course, saves it on the course and removes the old file. Returns the new URL. */
export async function uploadCourseCover(courseId: string, cover: Blob, previousUrl: string | null): Promise<string> {
  const ext = cover.type === 'image/webp' ? 'webp' : 'jpg';
  const path = `${courseId}/${crypto.randomUUID()}.${ext}`;
  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, cover, {
    contentType: cover.type,
    // New uploads get a new name, so they can be cached for good.
    cacheControl: '31536000',
    upsert: false,
  });
  if (uploadError) throw new CoverError('upload_failed');

  const url = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  const { error } = await supabase.from('courses').update({ cover_url: url }).eq('id', courseId);
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw error;
  }
  const old = pathOf(previousUrl);
  if (old) await supabase.storage.from(BUCKET).remove([old]).catch(() => undefined);
  return url;
}

/** Back to the automatic cover. */
export async function removeCourseCover(courseId: string, previousUrl: string | null): Promise<void> {
  const { error } = await supabase.from('courses').update({ cover_url: null }).eq('id', courseId);
  if (error) throw error;
  const old = pathOf(previousUrl);
  if (old) await supabase.storage.from(BUCKET).remove([old]).catch(() => undefined);
}
