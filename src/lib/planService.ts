import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { errorMessage } from './errors';
import { getTelegramInitData, openInvoice } from './telegram';
import type { TKey, Vars } from './i18n';

/** Creator plans (migration 022). Students never pay the platform. */
export type PlanId = 'free' | 'pro500' | 'pro2000' | 'unlimited';

export interface PlanLimits {
  /** null = no limit. */
  max_active: number | null;
  max_published: number | null;
  paid_courses: boolean;
  export: boolean;
  announcements_per_day: number;
}

export interface PlanUsage {
  /** The plan in force (a lapsed paid plan counts for 7 more days, then free). */
  plan: PlanId;
  subscribed_plan: PlanId;
  period_end: string | null;
  /** Renews every month (migration 023); false after "Cancel renewal". */
  auto_renew?: boolean;
  /** Paid for in the app, so it can be cancelled there (not granted by hand). */
  subscribed_in_app?: boolean;
  limits: PlanLimits;
  /** Students who joined or opened a lesson in the last 30 days, across all courses. */
  active_students: number;
  published_courses: number;
  /** Set while at the student limit: new students may join for 7 days from here. */
  over_limit_since: string | null;
}

export const GRACE_DAYS = 7;

/** Plans as shown on the Plans screen. Prices in Telegram Stars per month. */
export const PLANS: Array<{ id: PlanId; price: number; limits: PlanLimits }> = [
  { id: 'free', price: 0, limits: { max_active: 30, max_published: 1, paid_courses: false, export: false, announcements_per_day: 1 } },
  { id: 'pro500', price: 700, limits: { max_active: 500, max_published: null, paid_courses: true, export: true, announcements_per_day: 3 } },
  { id: 'pro2000', price: 1500, limits: { max_active: 2000, max_published: null, paid_courses: true, export: true, announcements_per_day: 3 } },
  { id: 'unlimited', price: 3000, limits: { max_active: null, max_published: null, paid_courses: true, export: true, announcements_per_day: 5 } },
];

export const PLAN_NAME: Record<PlanId, TKey> = {
  free: 'plan.name.free',
  pro500: 'plan.name.pro500',
  pro2000: 'plan.name.pro2000',
  unlimited: 'plan.name.unlimited',
};

export async function fetchPlanUsage(): Promise<PlanUsage> {
  const { data, error } = await supabase.rpc('my_plan_usage');
  if (error) throw error;
  if (!data || typeof data !== 'object' || !('limits' in data)) throw new Error('No plan information');
  return data as PlanUsage;
}

// One copy for the whole app; screens that change usage call refreshPlanUsage().
let cached: PlanUsage | null = null;
let pending: Promise<PlanUsage | null> | null = null;
const listeners = new Set<(u: PlanUsage | null) => void>();

export function refreshPlanUsage(): Promise<PlanUsage | null> {
  pending = fetchPlanUsage()
    .then((u) => (cached = u))
    // Before migration 022, or offline: no plan info, nothing is gated in the app.
    .catch(() => cached)
    .then((u) => {
      listeners.forEach((l) => l(u));
      return u;
    });
  return pending;
}

/** The signed-in creator's plan and usage; null until loaded or when unavailable. */
export function usePlanUsage(): PlanUsage | null {
  const [usage, setUsage] = useState<PlanUsage | null>(cached);
  useEffect(() => {
    listeners.add(setUsage);
    if (!cached && !pending) refreshPlanUsage();
    return () => {
      listeners.delete(setUsage);
    };
  }, []);
  return usage;
}

/** Days of grace left while at the student limit (0 = joining is blocked). */
export function graceDaysLeft(usage: PlanUsage, now = Date.now()): number | null {
  if (!usage.over_limit_since) return null;
  const end = new Date(usage.over_limit_since).getTime() + GRACE_DAYS * 86_400_000;
  return Math.max(0, Math.ceil((end - now) / 86_400_000));
}

const PLAN_ERRORS: Record<string, TKey> = {
  plan_limit: 'plan.err.full',
  plan_course_limit: 'plan.err.courses',
  plan_feature: 'plan.err.feature',
};

/** A readable message for errors from the plan limits, otherwise the error itself. */
export function describeError(err: unknown, t: (key: TKey, vars?: Vars) => string, fallback: string): string {
  const message = errorMessage(err, '');
  const key = PLAN_ERRORS[message];
  return key ? t(key) : errorMessage(err, fallback);
}

async function callPlanFunction(body: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/plan-checkout`, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ init_data: getTelegramInitData(), ...body }),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, data };
  } catch {
    return { ok: false, data: {} };
  }
}

export type SubscribeResult = 'active' | 'pending' | 'cancelled' | 'already' | 'outside_telegram' | 'failed';

/**
 * Pays for a plan: opens Telegram's Stars subscription checkout, then waits
 * (up to ~30 s) for the webhook to switch the plan on.
 */
export async function subscribeToPlan(plan: PlanId): Promise<SubscribeResult> {
  const { ok, data } = await callPlanFunction({ action: 'checkout', plan });
  if (!ok || typeof data.url !== 'string') return data.error === 'already_subscribed' ? 'already' : 'failed';
  const status = await openInvoice(data.url);
  if (status === null) return 'outside_telegram';
  if (status === 'cancelled') return 'cancelled';
  if (status !== 'paid' && status !== 'pending') return 'failed';
  for (let i = 0; i < 15; i++) {
    const usage = await refreshPlanUsage();
    if (usage?.plan === plan && usage.subscribed_in_app) return 'active';
    await new Promise((r) => setTimeout(r, 2000));
  }
  return 'pending';
}

/** Stops (or restarts) the monthly renewal of the plan in force. */
export async function setPlanRenewal(renew: boolean): Promise<boolean> {
  const { ok } = await callPlanFunction({ action: renew ? 'resume' : 'cancel' });
  if (ok) await refreshPlanUsage();
  return ok;
}
