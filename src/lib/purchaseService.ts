import { supabase } from './supabase';
import { getTelegramInitData } from './telegram';
import type { Lesson, Module, ModuleWithLessons } from './types';

/** Must match the courses_price_stars_check constraint. */
export const MAX_PRICE_STARS = 10_000;
/** Shown before the fee can be loaded; the database decides the real value. */
export const DEFAULT_FEE_PERCENT = 7;
/** Rough value of one Star to the seller, for "≈ $" hints only. */
export const USD_PER_STAR = 0.013;

/**
 * Selling courses for Stars through the platform bot. Off: creators sell their
 * own way (plans, migration 022); the database refuses new checkouts too.
 * Set VITE_STARS_SALES=on (and stars_sales_enabled() in the database) to bring it back.
 */
export const STARS_SALES_ON = import.meta.env.VITE_STARS_SALES === 'on';

export function isPaid(course: { price_stars?: number | null }): boolean {
  return (course.price_stars ?? 0) > 0;
}

/** Platform fee and the creator's share of one sale, as purchase_complete() computes them. */
export function splitPrice(price: number, feePercent: number): { fee: number; net: number } {
  const fee = Math.round((price * feePercent) / 100);
  return { fee, net: price - fee };
}

/** "$6" / "$12.40" — rough, for hints. */
export function approxUsd(stars: number): string {
  const usd = stars * USD_PER_STAR;
  return `$${usd >= 10 ? Math.round(usd) : usd.toFixed(2).replace(/\.00$/, '')}`;
}

export async function fetchFeePercent(creatorId: string): Promise<number> {
  const { data, error } = await supabase.rpc('platform_fee_percent', { p_creator_id: creatorId });
  if (error || data === null || data === undefined) return DEFAULT_FEE_PERCENT;
  return Number(data);
}

/**
 * Modules and lesson titles of a course, for the page of a paid course the
 * student hasn't bought (its lessons themselves aren't readable yet).
 */
/** True when the user has paid for the course (and so may re-join it for free). */
export async function hasPaidFor(courseId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('course_purchases')
    .select('id')
    .eq('course_id', courseId)
    .eq('buyer_id', userId)
    .eq('status', 'paid')
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

export async function fetchCourseOutline(courseId: string): Promise<ModuleWithLessons[]> {
  const { data, error } = await supabase.rpc('course_outline', { p_course_id: courseId });
  if (error) throw error;
  type OutlineLesson = Pick<Lesson, 'id' | 'module_id' | 'title' | 'position' | 'media_type' | 'media_duration'>;
  return ((data ?? []) as Array<Module & { lessons: OutlineLesson[] }>).map((m) => ({
    ...m,
    lessons: m.lessons.map(
      (l): Lesson => ({
        ...l,
        description: null,
        content: null,
        telegram_url: null,
        created_at: '',
        updated_at: '',
        media_kind: null,
        media_file_id: null,
        media_file_name: null,
        media_mime_type: null,
        media_file_size: null,
        media_thumb_file_id: null,
      })
    ),
  }));
}

export type InvoiceResult =
  | { ok: true; url: string }
  | { ok: false; error: 'already_owned' | 'not_for_sale' | 'failed' };

/** Opens a Stars checkout for the course (see the course-invoice function). */
export async function createCourseInvoice(courseId: string): Promise<InvoiceResult> {
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/course-invoice`, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ init_data: getTelegramInitData(), course_id: courseId, accept_terms: true }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && typeof data?.url === 'string') return { ok: true, url: data.url };
    if (data?.error === 'already_owned' || data?.error === 'not_for_sale') return { ok: false, error: data.error };
    return { ok: false, error: 'failed' };
  } catch {
    return { ok: false, error: 'failed' };
  }
}

export interface CourseSales {
  count: number;
  /** Stars the creator earned after the platform fee. */
  creatorStars: number;
}

/** Paid sales of a course (creator only; RLS shows a creator their own sales). */
export async function fetchCourseSales(courseId: string): Promise<CourseSales> {
  const { data, error } = await supabase
    .from('course_purchases')
    .select('creator_stars')
    .eq('course_id', courseId)
    .eq('status', 'paid');
  if (error) throw error;
  const rows = (data ?? []) as Array<{ creator_stars: number | null }>;
  return { count: rows.length, creatorStars: rows.reduce((n, r) => n + (r.creator_stars ?? 0), 0) };
}
