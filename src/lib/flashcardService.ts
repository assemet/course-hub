import { supabase } from './supabase';
import { CoverError, MAX_SOURCE_BYTES, loadImage, toBlob } from './coverService';

export interface Flashcard {
  id: string;
  module_id: string;
  position: number;
  front: string;
  back: string;
  /** Storage paths in the `flashcard-images` bucket (migration 019). */
  front_image: string | null;
  back_image: string | null;
}

/** What the editor saves for one card. */
export type CardContent = Pick<Flashcard, 'front' | 'back' | 'front_image' | 'back_image'>;

/** The current student's Leitner state for one card (absent = never reviewed). */
export interface FlashcardReview {
  card_id: string;
  box: number;
  due_at: string;
  reviews: number;
  lapses: number;
}

export interface ModuleFlashcardStats {
  module_id: string;
  total: number;
  due: number;
  learned: number;
  next_due_at: string | null;
}

const CARD_COLUMNS = 'id, module_id, position, front, back, front_image, back_image';

// ---------------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------------

export async function fetchFlashcardStats(courseId: string): Promise<Map<string, ModuleFlashcardStats>> {
  const { data, error } = await supabase.rpc('course_flashcard_stats', { p_course_id: courseId });
  if (error) throw error;
  return new Map(((data ?? []) as ModuleFlashcardStats[]).map((s) => [s.module_id, s]));
}

export async function fetchCards(moduleIds: string[]): Promise<Flashcard[]> {
  if (moduleIds.length === 0) return [];
  const { data, error } = await supabase
    .from('flashcards')
    .select(CARD_COLUMNS)
    .in('module_id', moduleIds)
    .order('position', { ascending: true });
  if (error) throw error;
  return (data ?? []) as Flashcard[];
}

export async function fetchMyReviews(cardIds: string[]): Promise<Map<string, FlashcardReview>> {
  if (cardIds.length === 0) return new Map();
  const { data, error } = await supabase
    .from('flashcard_reviews')
    .select('card_id, box, due_at, reviews, lapses')
    .in('card_id', cardIds);
  if (error) throw error;
  return new Map(((data ?? []) as FlashcardReview[]).map((r) => [r.card_id, r]));
}

/** Records an answer; the database moves the card between boxes. */
export async function reviewCard(cardId: string, known: boolean): Promise<FlashcardReview> {
  const { data, error } = await supabase.rpc('review_flashcard', { p_card_id: cardId, p_known: known });
  if (error) throw error;
  return data as FlashcardReview;
}

export const SESSION_SIZE = 20;

/**
 * Cards to study now: due reviews first (oldest due first), then new cards in
 * course order. `all` ignores the schedule (practice everything).
 */
export function buildSession(
  cards: Flashcard[],
  reviews: Map<string, FlashcardReview>,
  moduleOrder: string[],
  all = false
): Flashcard[] {
  const now = Date.now();
  const order = (c: Flashcard) => moduleOrder.indexOf(c.module_id) * 100000 + c.position;
  const due = cards
    .filter((c) => reviews.has(c.id) && (all || new Date(reviews.get(c.id)!.due_at).getTime() <= now))
    .sort((a, b) => new Date(reviews.get(a.id)!.due_at).getTime() - new Date(reviews.get(b.id)!.due_at).getTime());
  const fresh = cards.filter((c) => !reviews.has(c.id)).sort((a, b) => order(a) - order(b));
  return [...due, ...fresh].slice(0, all ? cards.length : SESSION_SIZE);
}

// ---------------------------------------------------------------------------
// Creator
// ---------------------------------------------------------------------------

export async function fetchModuleCards(moduleId: string): Promise<Flashcard[]> {
  return fetchCards([moduleId]);
}

export async function addCards(
  moduleId: string,
  startPosition: number,
  cards: Array<{ front: string; back: string; front_image?: string | null; back_image?: string | null }>
): Promise<void> {
  if (cards.length === 0) return;
  const { error } = await supabase.from('flashcards').insert(
    cards.map((c, i) => ({
      module_id: moduleId,
      position: startPosition + i,
      front: c.front,
      back: c.back,
      front_image: c.front_image ?? null,
      back_image: c.back_image ?? null,
    }))
  );
  if (error) throw error;
}

/** Saves a card and removes pictures it no longer uses. */
export async function updateCard(card: Flashcard, content: CardContent): Promise<void> {
  const { error } = await supabase.from('flashcards').update(content).eq('id', card.id);
  if (error) throw error;
  await removeCardImages(
    [card.front_image, card.back_image].filter((p) => p && p !== content.front_image && p !== content.back_image)
  );
}

export async function deleteCard(card: Flashcard): Promise<void> {
  const { error } = await supabase.from('flashcards').delete().eq('id', card.id);
  if (error) throw error;
  await removeCardImages([card.front_image, card.back_image]);
}

// ---------------------------------------------------------------------------
// Pictures (private bucket; viewers get short-lived links)
// ---------------------------------------------------------------------------

const IMAGE_BUCKET = 'flashcard-images';
/** Longest side of a stored card picture. */
export const CARD_IMAGE_SIZE = 1024;
const LINK_SECONDS = 60 * 60;

/** Scales a photo down (longest side 1024 px, never up) and compresses it. */
export async function prepareCardImage(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new CoverError('not_image');
  if (file.size > MAX_SOURCE_BYTES) throw new CoverError('too_large');
  const img = await loadImage(file);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) throw new CoverError('unreadable');
  const scale = Math.min(1, CARD_IMAGE_SIZE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new CoverError('unreadable');
  // Transparent PNGs would turn black in JPEG; give them a white background.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const webp = await toBlob(canvas, 'image/webp', 0.82);
  if (webp && webp.type === 'image/webp') return webp;
  const jpeg = await toBlob(canvas, 'image/jpeg', 0.84);
  if (!jpeg) throw new CoverError('unreadable');
  return jpeg;
}

/** Uploads a prepared picture into the course's folder; returns its path. */
export async function uploadCardImage(courseId: string, image: Blob): Promise<string> {
  const path = `${courseId}/${crypto.randomUUID()}.${image.type === 'image/webp' ? 'webp' : 'jpg'}`;
  const { error } = await supabase.storage.from(IMAGE_BUCKET).upload(path, image, {
    contentType: image.type,
    cacheControl: '31536000',
    upsert: false,
  });
  if (error) throw new CoverError('upload_failed');
  return path;
}

/** Best effort: a leftover file only costs a little storage. */
export async function removeCardImages(paths: Array<string | null | undefined>): Promise<void> {
  const list = paths.filter((p): p is string => !!p);
  links.forEach((_, p) => list.includes(p) && links.delete(p));
  if (list.length) await supabase.storage.from(IMAGE_BUCKET).remove(list).catch(() => undefined);
}

const links = new Map<string, { url: string; until: number }>();

/** Viewable links for card pictures, fetched in one request and reused while fresh. */
export async function cardImageLinks(paths: Array<string | null | undefined>): Promise<Map<string, string>> {
  const soon = Date.now() + 5 * 60 * 1000;
  const wanted = [...new Set(paths.filter((p): p is string => !!p))];
  const missing = wanted.filter((p) => (links.get(p)?.until ?? 0) < soon);
  if (missing.length) {
    const { data, error } = await supabase.storage.from(IMAGE_BUCKET).createSignedUrls(missing, LINK_SECONDS);
    if (error) throw error;
    const until = Date.now() + LINK_SECONDS * 1000;
    for (const item of data ?? []) {
      if (item.path && item.signedUrl) links.set(item.path, { url: item.signedUrl, until });
    }
  }
  const out = new Map<string, string>();
  for (const p of wanted) {
    const link = links.get(p);
    if (link) out.set(p, link.url);
  }
  return out;
}

/**
 * Parses pasted lines into cards. Each line is "front | back"; a tab, " = " or
 * " : " also work (copying two columns from a spreadsheet gives tabs).
 * Returns cards and the 1-based numbers of lines that couldn't be read.
 */
export function parseBulkCards(text: string): { cards: Array<{ front: string; back: string }>; badLines: number[] } {
  const cards: Array<{ front: string; back: string }> = [];
  const badLines: number[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const match =
      line.match(/^(.+?)\s*\|\s*(.+)$/) ??
      line.match(/^(.+?)\t+(.+)$/) ??
      line.match(/^(.+?)\s+=\s+(.+)$/) ??
      line.match(/^(.+?)\s+:\s+(.+)$/);
    const front = match?.[1].trim() ?? '';
    const back = match?.[2].trim() ?? '';
    if (front && back && front.length <= 500 && back.length <= 1000) cards.push({ front, back });
    else badLines.push(i + 1);
  });
  return { cards, badLines };
}
