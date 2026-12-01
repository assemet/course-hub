import { Gauge, ArrowRight, AlertTriangle } from 'lucide-react';
import { Card } from '@/components/Card';
import { useI18n } from '@/lib/i18n';
import { PLAN_NAME, graceDaysLeft, usePlanUsage } from '@/lib/planService';

function Meter({ label, used, max, warn = true }: { label: string; used: number; max: number | null; warn?: boolean }) {
  const { t } = useI18n();
  const pct = max ? Math.min(100, Math.round((used / max) * 100)) : 0;
  const color = !max || !warn ? 'bg-blue-500' : pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-blue-500';
  return (
    <div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-600">{label}</span>
        <span className="font-semibold text-slate-800 tabular-nums">
          {max ? t('plan.usedOf', { used, max }) : t('plan.usedUnlimited', { used })}
        </span>
      </div>
      {max !== null && (
        <div className="mt-1.5 h-1.5 rounded-full bg-slate-100 overflow-hidden">
          <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.max(pct, used > 0 ? 3 : 0)}%` }} />
        </div>
      )}
    </div>
  );
}

/** Creator dashboard: current plan and how full it is. */
export function PlanUsageCard({ onOpenPlans }: { onOpenPlans: () => void }) {
  const { t } = useI18n();
  const usage = usePlanUsage();
  if (!usage) return null;

  const max = usage.limits.max_active;
  const atLimit = max !== null && usage.active_students >= max;
  const nearLimit = max !== null && !atLimit && usage.active_students >= max * 0.8;
  const grace = graceDaysLeft(usage);

  return (
    <Card className="p-4" onClick={onOpenPlans}>
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-indigo-50 flex items-center justify-center flex-shrink-0">
          <Gauge className="h-5 w-5 text-indigo-500" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-slate-900">{t('plan.yourPlan', { plan: t(PLAN_NAME[usage.plan]) })}</p>
          <p className="text-xs text-slate-500 mt-0.5">{t('plan.seePlans')}</p>
        </div>
        <ArrowRight className="h-4 w-4 text-slate-300 flex-shrink-0 rtl:rotate-180" />
      </div>
      <div className="mt-3 space-y-2.5">
        <Meter label={t('plan.activeStudents')} used={usage.active_students} max={max} />
        {usage.limits.max_published !== null && (
          <Meter label={t('plan.publishedCourses')} used={usage.published_courses} max={usage.limits.max_published} warn={false} />
        )}
      </div>
      {(atLimit || nearLimit) && (
        <p
          role="status"
          className={`mt-3 flex items-start gap-1.5 rounded-xl px-3 py-2 text-xs ${
            atLimit && grace === 0 ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
          {!atLimit
            ? t('plan.near')
            : grace === null || grace > 0
              ? t('plan.grace', { n: grace ?? 7 })
              : t('plan.full')}
        </p>
      )}
    </Card>
  );
}
