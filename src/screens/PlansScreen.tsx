import { Check, Minus, Sparkles } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Card } from '@/components/Card';
import { useI18n } from '@/lib/i18n';
import { PLANS, PLAN_NAME, usePlanUsage, type PlanLimits } from '@/lib/planService';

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

/** Creator: the plans, with the current one marked. Paying for a plan comes next. */
export function PlansScreen({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  const usage = usePlanUsage();
  const current = usage?.plan ?? 'free';

  const features = (l: PlanLimits) => [
    { ok: true, label: l.max_active === null ? t('plan.f.studentsUnlimited') : t('plan.f.students', { n: l.max_active.toLocaleString('en') }) },
    { ok: true, label: l.max_published === null ? t('plan.f.coursesUnlimited') : t('plan.f.courses', { n: l.max_published }) },
    { ok: true, label: t('plan.f.teaching') },
    { ok: l.paid_courses, label: t('plan.f.paid') },
    { ok: l.export, label: t('plan.f.export') },
    { ok: true, label: t('plan.f.announce', { n: l.announcements_per_day }) },
  ];

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader title={t('plan.title')} onBack={onBack} />
      <div className="px-4 py-5 space-y-4 pb-24">
        <div className="rounded-2xl bg-blue-50 px-4 py-3">
          <p className="text-sm font-semibold text-blue-900">{t('plan.noFee')}</p>
          <p className="text-xs text-blue-700 mt-0.5">{t('plan.activeExplained')}</p>
        </div>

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
                      <p className="text-[11px] text-slate-400">{t('plan.approx', { usd: `\u2066$${Math.round(p.price * RETAIL_USD_PER_STAR)}\u2069` })}</p>
                    </>
                  )}
                </div>
              </div>
              <ul className="mt-3 space-y-1.5">
                {features(p.limits).map((f) => (
                  <Row key={f.label} ok={f.ok} label={f.label} />
                ))}
              </ul>
            </Card>
          );
        })}

        <p className="text-center text-xs text-slate-500">{t('plan.paySoon')}</p>
      </div>
    </div>
  );
}
