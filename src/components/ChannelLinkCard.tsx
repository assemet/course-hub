import { useCallback, useEffect, useRef, useState } from 'react';
import { Radio, Plus, Link2Off, CheckCircle2 } from 'lucide-react';
import { Card } from '@/components/Card';
import { useI18n } from '@/lib/i18n';
import { errorMessage } from '@/lib/errors';
import { openTelegramLink } from '@/lib/telegram';
import { botHandle, buildAddToChannelLink } from '@/lib/deepLink';
import { fetchLinkedChannels, unlinkChannel, type LinkedChannel } from '@/lib/importService';

/**
 * Import Inbox: link the creator's own channel. The bot, added as an admin,
 * imports every new post there (telegram-webhook, migration 021).
 */
export function ChannelLinkCard() {
  const { t } = useI18n();
  const [channels, setChannels] = useState<LinkedChannel[] | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await fetchLinkedChannels();
      // A new channel arrived: the "waiting for Telegram" hint has done its job.
      if (count.current !== null && list.length > count.current) setWaiting(false);
      count.current = list.length;
      setChannels(list);
    } catch {
      setChannels((c) => c ?? []);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Coming back from Telegram's channel picker: show the new link.
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [load]);

  const connect = () => {
    setWaiting(true);
    openTelegramLink(buildAddToChannelLink());
  };

  const unlink = async (ch: LinkedChannel) => {
    if (!confirm(t('channel.unlinkConfirm', { name: ch.title ?? '' }))) return;
    try {
      setError(null);
      await unlinkChannel(ch.chat_id);
      setChannels((list) => {
        const next = (list ?? []).filter((c) => c.chat_id !== ch.chat_id);
        count.current = next.length;
        return next;
      });
    } catch (err) {
      setError(errorMessage(err, t('channel.err.unlink')));
    }
  };

  if (channels === null) return null;
  const linked = channels.length > 0;

  return (
    <Card className={`p-4 ${linked ? '' : 'bg-blue-50'}`}>
      <div className="flex items-start gap-3">
        <div className={`h-10 w-10 rounded-xl flex items-center justify-center flex-shrink-0 ${linked ? 'bg-green-500' : 'bg-blue-500'}`}>
          <Radio className="h-5 w-5 text-white" />
        </div>
        <div className="flex-1 min-w-0">
          <p className={`text-sm font-semibold ${linked ? 'text-slate-900' : 'text-blue-900'}`}>
            {linked ? t('channel.linkedTitle') : t('channel.title')}
          </p>
          <p className={`text-xs mt-0.5 ${linked ? 'text-slate-500' : 'text-blue-700'}`}>
            {linked ? t('channel.linkedBody') : t('channel.body')}
          </p>
        </div>
      </div>

      {linked && (
        <ul className="mt-3 space-y-2">
          {channels.map((ch) => (
            <li key={ch.chat_id} className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5">
              <CheckCircle2 className="h-4 w-4 text-green-500 flex-shrink-0" />
              <span dir="auto" className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-800 text-start">
                {ch.title ?? ch.username ?? ch.chat_id}
              </span>
              <button
                onClick={() => unlink(ch)}
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold text-red-500 hover:bg-red-50 flex-shrink-0"
              >
                <Link2Off className="h-3.5 w-3.5" /> {t('channel.unlink')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          onClick={connect}
          className={
            linked
              ? 'inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600'
              : 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-500 text-white text-sm font-semibold active:scale-95 transition-all'
          }
        >
          <Plus className="h-4 w-4" />
          {linked ? t('channel.linkAnother') : t('channel.link')}
        </button>
      </div>

      {(waiting || !linked) && (
        <p className="mt-2.5 text-[11px] leading-relaxed text-slate-500">
          {waiting ? t('channel.waiting') : t('channel.manual', { bot: `\u2066${botHandle()}\u2069` })}
        </p>
      )}
      {linked && <p className="mt-2 text-[11px] text-amber-700">{t('channel.dontDelete')}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-600">{error}</p>}
    </Card>
  );
}
