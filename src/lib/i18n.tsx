import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getTelegramUser } from './telegram';
import en from '@/locales/en';
import { LANGUAGES, isLang, type Lang } from '@/locales';
import type { Dictionary, TKey } from '@/locales/types';
import type { Vars } from '@/locales/plural';

// The texts live in src/locales/ (one file per language); this file picks the
// language, loads its file and formats texts, dates and times.
export type { Lang, TKey, Vars };

const STORAGE_KEY = 'course-hub.lang';

// ---------------------------------------------------------------------------
// Loading language files
// ---------------------------------------------------------------------------

const loaded: Partial<Record<Lang, Partial<Dictionary>>> = { en };
const loading: Partial<Record<Lang, Promise<Partial<Dictionary>>>> = {};

function loadDictionary(lang: Lang): Promise<Partial<Dictionary>> {
  const ready = loaded[lang];
  if (ready) return Promise.resolve(ready);
  loading[lang] ??= LANGUAGES[lang]
    .load()
    .then((m) => (loaded[lang] = m.default))
    // Offline or a failed download: fall back to English rather than a blank app.
    .catch(() => {
      delete loading[lang];
      return en;
    });
  return loading[lang]!;
}

// ---------------------------------------------------------------------------
// Language detection & persistence
// ---------------------------------------------------------------------------

function readStoredLang(): Lang | null {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return isLang(v) ? v : null;
  } catch {
    return null;
  }
}

function storeLang(lang: Lang): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // storage can be unavailable in some webviews; the choice just won't persist
  }
}

/**
 * Explicit choice wins; otherwise follow the Telegram client language.
 * Arabic is the default when Telegram doesn't tell us.
 */
function detectLang(): Lang {
  const stored = readStoredLang();
  if (stored) return stored;
  const code = getTelegramUser()?.language_code?.toLowerCase();
  if (code && !code.startsWith('ar')) return 'en';
  return 'ar';
}

function applyDocumentLang(lang: Lang): void {
  document.documentElement.lang = lang;
  document.documentElement.dir = LANGUAGES[lang].dir;
}

// Start downloading the user's language right away, alongside the app's other startup work.
const initialLang = detectLang();
void loadDictionary(initialLang);

// ---------------------------------------------------------------------------
// React context
// ---------------------------------------------------------------------------

export type TFunction = (key: TKey, vars?: Vars) => string;

interface I18nValue {
  lang: Lang;
  dir: 'rtl' | 'ltr';
  setLang: (lang: Lang) => void;
  t: TFunction;
  formatDate: (iso: string) => string;
  /** "3 days ago", "yesterday", "منذ 3 أيام", "أمس" */
  formatRelative: (iso: string) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  // The language asked for, and the one on screen (switches once its file has loaded).
  const [wanted, setWanted] = useState<Lang>(initialLang);
  const [active, setActive] = useState<{ lang: Lang; dict: Partial<Dictionary> } | null>(() => {
    const dict = loaded[initialLang];
    return dict ? { lang: initialLang, dict } : null;
  });

  useEffect(() => {
    let current = true;
    loadDictionary(wanted).then((dict) => {
      if (!current) return;
      setActive({ lang: wanted, dict });
      applyDocumentLang(wanted);
    });
    return () => {
      current = false;
    };
  }, [wanted]);

  const setLang = useCallback((next: Lang) => {
    storeLang(next);
    setWanted(next);
  }, []);

  const value = useMemo<I18nValue | null>(() => {
    if (!active) return null;
    const { lang, dict } = active;
    const t: TFunction = (key, vars = {}) => {
      const entry = dict[key] ?? en[key];
      if (typeof entry === 'function') return entry(vars);
      return entry.replace(/\{(\w+)\}/g, (_, name: string) =>
        name in vars ? String(vars[name]) : `{${name}}`
      );
    };
    // Latin digits read more naturally across the Arab world in a mixed UI.
    const locale = lang === 'ar' ? 'ar-u-nu-latn' : 'en';
    const formatDate = (iso: string) => new Date(iso).toLocaleDateString(locale);
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    const formatRelative = (iso: string) => {
      const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
      const abs = Math.abs(seconds);
      if (abs < 60) return rtf.format(0, 'second');
      if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute');
      if (abs < 86400) return rtf.format(Math.round(seconds / 3600), 'hour');
      if (abs < 86400 * 30) return rtf.format(Math.round(seconds / 86400), 'day');
      if (abs < 86400 * 365) return rtf.format(Math.round(seconds / (86400 * 30)), 'month');
      return rtf.format(Math.round(seconds / (86400 * 365)), 'year');
    };
    return { lang, dir: LANGUAGES[lang].dir, setLang, t, formatDate, formatRelative };
  }, [active, setLang]);

  // Until the first language file arrives the splash screen (index.html) stays up.
  if (!value) return null;
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside <I18nProvider>');
  return ctx;
}
