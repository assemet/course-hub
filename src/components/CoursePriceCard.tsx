import { useEffect, useState } from 'react';
import { Star, TrendingUp } from 'lucide-react';
import { Card } from '@/components/Card';
import { useI18n } from '@/lib/i18n';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errors';
import { hapticFeedback } from '@/lib/telegram';
import {
  MAX_PRICE_STARS, DEFAULT_FEE_PERCENT, approxUsd, fetchCourseSales, fetchFeePercent, splitPrice,
  type CourseSales,
} from '@/lib/purchaseService';
import type { Course } from '@/lib/types';

const QUICK_PRICES = [100, 250, 500, 1000];

/** Creator: make a course free or set its price in Stars, and see its sales. */
export function CoursePriceCard({ course, onSaved }: { course: Course; onSaved: (price: number) => void }) {
  const { t } = useI18n();
  const saved = course.price_stars ?? 0;
  const [paid, setPaid] = useState(saved > 0);
  const [input, setInput] = useState(saved > 0 ? String(saved) : '500');
  const [feePercent, setFeePercent] = useState(DEFAULT_FEE_PERCENT);
  const [sales, setSales] = useState<CourseSales | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fetchFeePercent(course.creator_id).then(setFeePercent);
    fetchCourseSales(course.id).then(setSales).catch(() => setSales(null));
  }, [course.id, course.creator_id]);

  const price = paid ? Number(input) : 0;
  const valid = !paid || (Number.isInteger(price) && price >= 1 && price <= MAX_PRICE_STARS);
  const changed = price !== saved;
  const { fee, net } = splitPrice(valid && paid ? price : 0, feePercent);

  const save = async () => {
    if (!valid) return setMessage({ ok: false, text: t('price.invalid', { max: MAX_PRICE_STARS }) });
    try {
      setSaving(true);
      setMessage(null);
      const { error } = await supabase.from('courses').update({ price_stars: price }).eq('id', course.id);
      if (error) throw error;
      onSaved(price);
      hapticFeedback('success');
      setMessage({ ok: true, text: t('price.saved') });
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err, t('price.saveFailed')) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-xl bg-amber-50 flex items-center justify-center flex-shrink-0">
          <Star className="h-5 w-5 text-amber-500" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-slate-900">{t('price.title')}</p>
          <p className="text-xs text-slate-500 mt-0.5">{t('price.hint')}</p>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="radiogroup" aria-label={t('price.title')}>
        {[false, true].map((isPaid) => (
          <button
            key={String(isPaid)}
            type="button"
            role="radio"
            aria-checked={paid === isPaid}
            onClick={() => {
              setPaid(isPaid);
              setMessage(null);
            }}
            className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
              paid === isPaid ? 'bg-surface text-slate-900 shadow-sm' : 'text-slate-500'
            }`}
          >
            {isPaid ? t('price.paid') : t('price.free')}
          </button>
        ))}
      </div>

      {paid && (
        <div className="mt-3">
          <label htmlFor="course-price" className="text-xs font-medium text-slate-600">
            {t('price.label')}
          </label>
          <div className="mt-1 flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <input
                id="course-price"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_PRICE_STARS}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value.replace(/[^\d]/g, '').slice(0, 5));
                  setMessage(null);
                }}
                className={`w-full ps-3.5 pe-9 py-2.5 rounded-xl border text-base font-semibold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                  valid ? 'border-slate-200' : 'border-red-300'
                }`}
              />
              <span className="absolute end-3 top-1/2 -translate-y-1/2 text-base" aria-hidden="true">⭐</span>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {QUICK_PRICES.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setInput(String(q))}
                className={`px-3 py-1 rounded-full text-xs font-semibold tabular-nums transition-colors ${
                  price === q ? 'bg-amber-500 text-[#0B2463]' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {q} ⭐
              </button>
            ))}
          </div>
          {valid ? (
            <p className="mt-2.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              {t('price.breakdown', { pct: feePercent, fee, net, usd: `\u2066${approxUsd(net)}\u2069` })}
            </p>
          ) : (
            <p role="alert" className="mt-2 text-xs text-red-600">{t('price.invalid', { max: MAX_PRICE_STARS })}</p>
          )}
        </div>
      )}

      {changed && course.status === 'published' && (
        <p className="mt-2 text-xs text-slate-500">{paid ? t('price.keepAccess') : t('price.becomesFree')}</p>
      )}

      {changed && (
        <button
          onClick={save}
          disabled={saving || !valid}
          className="mt-3 w-full py-2.5 rounded-xl bg-blue-500 text-white text-sm font-semibold disabled:opacity-50 active:scale-[0.98] transition-all"
        >
          {t('price.save')}
        </button>
      )}
      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={`mt-2 text-xs ${message.ok ? 'text-green-600' : 'text-red-600'}`}>
          {message.text}
        </p>
      )}

      {(saved > 0 || (sales?.count ?? 0) > 0) && (
        <div className="mt-3 pt-3 border-t border-slate-100 flex items-center gap-2 text-xs">
          <TrendingUp className="h-4 w-4 text-green-600 flex-shrink-0" />
          <span className="font-semibold text-slate-700">
            {sales && sales.count > 0 ? t('price.sales', { n: sales.count, stars: sales.creatorStars }) : t('price.noSales')}
          </span>
          <span className="text-slate-400">· {t('price.payouts')}</span>
        </div>
      )}
    </Card>
  );
}
