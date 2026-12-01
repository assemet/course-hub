import { useState } from 'react';
import { Check, Minus, Sparkles, RefreshCw } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Card } from '@/components/Card';
import { useI18n } from '@/lib/i18n';
import { hapticFeedback } from '@/lib/telegram';
import {
  PLANS, PLAN_NAME, setPlanRenewal, subscribeToPlan, usePlanUsage,
  type PlanId, type PlanLimits, type SubscribeResult,
} from '@/lib/planService';

/** What a teacher roughly pays for Stars in the Telegram app (store prices vary). */
const RETAIL_USD_PER_STAR = 0.019;

function Row({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className={`flex items-start gap-2 text-sm ${ok ? 'text-slate-700' : 'text-slate-400'}`}>
      {ok ? <Check className="h-4 w-4 text-green-500 flex-shrink-0 mt-0.5" /> : <Minus className="h-4 w-4 flex-shrink-0 mt-0.5" />}
      <span>{label}</span>
    </li>
  );
}

const RESULT_KEYS = {
  active: 'plan.pay.active',
  pending: 'plan.pay.pending',
  already: 'plan.pay.already',
  outside_telegram: 'plan.pay.outside',
  failed: 'plan.pay.failed',
} as const;

/** Creator: the plans, the current one, and paying for a plan with a monthly Stars subscription. */
export function PlansScreen({ onBack, onOpenTerms }: { onBack: () => void; onOpenTerms: () => void }) {
  const { t, formatDate } = useI18n();
  const usage = usePlanUsage();
  const current = usage?.plan ?? 'free';
  const inApp = !!usage?.subscribed_in_app && current !== 'free';
  const [busy, setBusy] = useState<PlanId | 'renewal' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const features = (l: PlanLimits) => [
    { ok: true, label: l.max_active === null ? t('plan.f.studentsUnlimited') : t('plan.f.students', { n: l.max_active.toLocaleString('en') }) },
    { ok: true, label: l.max_published === null ? t('plan.f.coursesUnlimited') : t('plan.f.courses', { n: l.max_published }) },
    { ok: true, label: t('plan.f.teaching') },
    { ok: l.paid_courses, label: t('plan.f.paid') },
    { ok: l.export, label: t('plan.f.export') },
    { ok: true, label: t('plan.f.announce', { n: l.announcements_per_day }) },
  ];

  const subscribe = async (plan: PlanId) => {
    setBusy(plan);
    setMessage(null);
    const result: SubscribeResult = await subscribeToPlan(plan);
    setBusy(null);
    if (result === 'cancelled') return;
    hapticFeedback(result === 'active' ? 'success' : result === 'pending' ? 'warning' : 'error');
    setMessage({ ok: result === 'active' || result === 'pending', text: t(RESULT_KEYS[result]) });
  };

  const toggleRenewal = async () => {
    const renew = !usage?.auto_renew;
    if (!renew && !confirm(t('plan.cancelConfirm', { date: usage?.period_end ? formatDate(usage.period_end) : '' }))) return;
    setBusy('renewal');
    setMessage(null);
    const ok = await setPlanRenewal(renew);
    setBusy(null);
    setMessage(ok ? null : { ok: false, text: t('plan.pay.failed') });
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader title={t('plan.title')} onBack={onBack} />
      <div className="px-4 py-5 space-y-4 pb-24">
        <div className="rounded-2xl bg-blue-50 px-4 py-3">
          <p className="text-sm font-semibold text-blue-900">{t('plan.noFee')}</p>
          <p className="text-xs text-blue-700 mt-0.5">{t('plan.activeExplained')}</p>
        </div>

        {message && (
          <p
            role="status"
            className={`rounded-xl px-3 py-2.5 text-sm font-medium ${message.ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}
          >
            {message.text}
          </p>
        )}

        {PLANS.map((p) => {
          const isCurrent = p.id === current;
          return (
            <Card key={p.id} className={`p-4 ${isCurrent ? 'ring-2 ring-blue-500' : ''}`}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-1.5 text-base font-bold text-slate-900">
                    {p.id !== 'free' && <Sparkles className="h-4 w-4 text-amber-500" />}
                    {t(PLAN_NAME[p.id])}
                  </p>
                  {isCurrent && (
                    <span className="mt-1 inline-block rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                      {t('plan.current')}
                    </span>
                  )}
                </div>
                <div className="text-end">
                  {p.price === 0 ? (
                    <p className="text-lg font-bold text-slate-900">{t('plan.free')}</p>
                  ) : (
                    <>
                      <p className="text-lg font-bold text-slate-900 tabular-nums">
                        {t('plan.perMonth', { stars: p.price.toLocaleString() })}
                      </p>
                      <p className="text-[11px] text-slate-400">{t('plan.approx', { usd: `⁦$${Math.round(p.price * RETAIL_USD_PER_STAR)}⁩` })}</p>
                    </>
                  )}
                </div>
              </div>
              <ul className="mt-3 space-y-1.5">
                {features(p.limits).map((f) => (
                  <Row key={f.label} ok={f.ok} label={f.label} />
                ))}
              </ul>

              {/* Current paid plan: when it renews or ends, and renewal on/off. */}
              {isCurrent && p.id !== 'free' && usage && (
                <div className="mt-4 rounded-xl bg-slate-50 px-3 py-2.5">
                  {!inApp ? (
                    <p className="text-xs text-slate-600">{t('plan.granted')}</p>
                  ) : (
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-xs text-slate-600">
                        {usage.period_end &&
                          (usage.auto_renew
                            ? t('plan.renewsOn', { date: formatDate(usage.period_end) })
                            : t('plan.endsOn', { date: formatDate(usage.period_end) }))}
                      </p>
                      <button
                        onClick={toggleRenewal}
                        disabled={busy !== null}
                        className={`flex-shrink-0 text-xs font-semibold disabled:opacity-50 ${usage.auto_renew ? 'text-red-500' : 'text-blue-600'}`}
                      >
                        {busy === 'renewal' ? t('common.loading') : usage.auto_renew ? t('plan.cancelRenewal') : t('plan.resumeRenewal')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Other paid plans: subscribe or switch. */}
              {!isCurrent && p.id !== 'free' && (
                <>
                  <button
                    onClick={() => subscribe(p.id)}
                    disabled={busy !== null}
                    className="mt-4 w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-blue-500 text-white text-sm font-semibold active:scale-[0.98] transition-all disabled:opacity-60"
                  >
                    {busy === p.id ? (
                      <>
                        <RefreshCw className="h-4 w-4 animate-spin" /> {t('plan.pay.waiting')}
                      </>
                    ) : current === 'free' ? (
                      t('plan.subscribe', { stars: p.price.toLocaleString() })
                    ) : (
                      t('plan.switch', { stars: p.price.toLocaleString() })
                    )}
                  </button>
                  {inApp && <p className="mt-1.5 text-[11px] text-slate-500 text-center">{t('plan.switchNote')}</p>}
                </>
              )}
            </Card>
          );
        })}

        <p className="text-center text-xs text-slate-500">
          {t('plan.termsLine')}{' '}
          <button onClick={onOpenTerms} className="font-semibold text-blue-600 underline-offset-2 hover:underline">
            {t('plan.termsLink')}
          </button>
        </p>
      </div>
    </div>
  );
}
