import { FileText, MessageCircle } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Card } from '@/components/Card';
import { useI18n, type TKey } from '@/lib/i18n';
import { openTelegramLink } from '@/lib/telegram';
import { buildBotChatLink } from '@/lib/deepLink';

/** Same points as the bot's /terms reply (telegram-webhook/payments.ts). */
const POINTS: Record<'course' | 'plan', TKey[]> = {
  course: ['terms.p1', 'terms.p2', 'terms.p3', 'terms.p4', 'terms.p5'],
  plan: ['planTerms.p1', 'planTerms.p2', 'planTerms.p3', 'planTerms.p4', 'planTerms.p5'],
};

export function TermsScreen({ kind = 'course', onBack }: { kind?: 'course' | 'plan'; onBack: () => void }) {
  const { t } = useI18n();
  const title = kind === 'plan' ? t('planTerms.title') : t('terms.title');
  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader title={title} onBack={onBack} />
      <div className="px-4 py-5 space-y-4">
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-blue-50 flex items-center justify-center">
              <FileText className="h-5 w-5 text-blue-500" />
            </div>
            <h1 className="text-lg font-bold text-slate-900">{title}</h1>
          </div>
          <ol className="mt-4 space-y-3">
            {POINTS[kind].map((key, i) => (
              <li key={key} className="flex gap-3 text-sm leading-relaxed text-slate-700">
                <span className="h-6 w-6 rounded-full bg-slate-100 text-xs font-bold text-slate-500 flex items-center justify-center flex-shrink-0">
                  {i + 1}
                </span>
                <span>{t(key)}</span>
              </li>
            ))}
          </ol>
        </Card>
        <Card className="p-4 flex items-center gap-3">
          <p className="flex-1 text-sm text-slate-600">
            {/* Keep the command left-to-right inside Arabic text. */}
            {t('terms.support')
              .split('/paysupport')
              .flatMap((part, i) => (i === 0 ? [part] : [<bdi key={i} dir="ltr" className="font-semibold">/paysupport</bdi>, part]))}
          </p>
          <button
            onClick={() => openTelegramLink(buildBotChatLink())}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-50 text-blue-600 text-xs font-semibold flex-shrink-0"
          >
            <MessageCircle className="h-4 w-4" /> {t('inbox.openBot')}
          </button>
        </Card>
      </div>
    </div>
  );
}
