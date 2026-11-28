import { useEffect, useRef, useState } from 'react';
import { Check, FileText, MessageCircleQuestion, Award, Loader2 } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { createCourseInvoice } from '@/lib/purchaseService';
import { fetchEnrollment } from '@/lib/courseService';
import { hapticFeedback, openInvoice } from '@/lib/telegram';

type State =
  | { kind: 'idle' }
  | { kind: 'opening' }
  | { kind: 'confirming' }
  | { kind: 'slow' }
  | { kind: 'error'; message: string };

/** How long to wait for the payment webhook to enroll the student. */
const CONFIRM_POLL_MS = 1500;
const CONFIRM_TRIES = 12;

/**
 * Price, what's included, terms agreement and the Buy button of a paid course.
 * Telegram takes the payment; the webhook enrolls the student, so after
 * "paid" this waits until the enrollment exists, then calls onPurchased.
 */
export function CoursePurchase({
  courseId,
  userId,
  price,
  lessonCount,
  onPurchased,
  onOpenTerms,
}: {
  courseId: string;
  userId: string;
  price: number;
  lessonCount: number;
  onPurchased: () => void;
  onOpenTerms: () => void;
}) {
  const { t } = useI18n();
  const [agreed, setAgreed] = useState(false);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const waitForAccess = async () => {
    setState({ kind: 'confirming' });
    for (let i = 0; i < CONFIRM_TRIES && alive.current; i++) {
      const enrollment = await fetchEnrollment(userId, courseId).catch(() => null);
      if (enrollment) {
        hapticFeedback('success');
        onPurchased();
        return;
      }
      await new Promise((r) => setTimeout(r, CONFIRM_POLL_MS));
    }
    if (alive.current) setState({ kind: 'slow' });
  };

  const handleBuy = async () => {
    if (!agreed) return;
    hapticFeedback('medium');
    setState({ kind: 'opening' });
    const invoice = await createCourseInvoice(courseId);
    if (!invoice.ok) {
      if (invoice.error === 'already_owned') return onPurchased();
      setState({ kind: 'error', message: invoice.error === 'not_for_sale' ? t('buy.notForSale') : t('buy.failed') });
      return;
    }
    const status = await openInvoice(invoice.url);
    if (status === null) return setState({ kind: 'error', message: t('buy.outsideTelegram') });
    if (status === 'paid' || status === 'pending') return waitForAccess();
    if (status === 'cancelled') return setState({ kind: 'idle' });
    hapticFeedback('error');
    setState({ kind: 'error', message: t('buy.failed') });
  };

  const busy = state.kind === 'opening' || state.kind === 'confirming';

  return (
    <div className="mt-4 rounded-2xl bg-amber-50/70 ring-1 ring-amber-200/70 p-4">
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-bold text-slate-900 tabular-nums">
          <bdi>{price}</bdi> <span className="text-2xl">⭐</span>
        </span>
      </div>
      <p className="mt-0.5 text-xs text-slate-500">{t('buy.paidWith')}</p>

      <p className="mt-4 text-xs font-semibold text-slate-500">{t('buy.includes')}</p>
      <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
        <li className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-blue-500 flex-shrink-0" /> {t('common.lessonsCount', { n: lessonCount })}
        </li>
        <li className="flex items-center gap-2">
          <MessageCircleQuestion className="h-4 w-4 text-blue-500 flex-shrink-0" /> {t('buy.incQuestions')}
        </li>
        <li className="flex items-center gap-2">
          <Award className="h-4 w-4 text-blue-500 flex-shrink-0" /> {t('buy.incCertificate')}
        </li>
      </ul>

      <div className="mt-4 flex items-start gap-2.5 cursor-pointer select-none">
        <button
          type="button"
          role="checkbox"
          aria-checked={agreed}
          onClick={() => setAgreed((a) => !a)}
          disabled={busy}
          className={`mt-0.5 h-5 w-5 rounded-md flex items-center justify-center flex-shrink-0 border-2 transition-colors ${
            agreed ? 'bg-blue-500 border-blue-500' : 'bg-surface border-slate-300'
          }`}
        >
          {agreed && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
        </button>
        <span className="text-xs text-slate-600 leading-relaxed" onClick={() => !busy && setAgreed((a) => !a)}>
          {t('buy.agree')}{' '}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenTerms();
            }}
            className="font-semibold text-blue-600 underline underline-offset-2"
          >
            {t('buy.terms')}
          </button>
        </span>
      </div>

      {state.kind === 'slow' ? (
        <div role="status" className="mt-4 rounded-xl bg-surface px-3 py-3 text-sm text-slate-700">
          {t('buy.slow')}
          <button onClick={waitForAccess} className="mt-2 block text-sm font-semibold text-blue-600">
            {t('buy.checkAgain')}
          </button>
        </div>
      ) : (
        <button
          onClick={handleBuy}
          disabled={!agreed || busy}
          className="mt-4 w-full flex items-center justify-center gap-2 py-3.5 rounded-xl bg-amber-500 text-[#0B2463] text-[15px] font-bold shadow-sm active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100 transition-all"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {state.kind === 'opening'
            ? t('buy.opening')
            : state.kind === 'confirming'
              ? t('buy.confirming')
              : t('buy.button', { n: price })}
        </button>
      )}

      {state.kind === 'error' && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {state.message}
        </p>
      )}
    </div>
  );
}
