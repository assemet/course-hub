import en from './en';
import type { Dictionary } from './types';

/**
 * The app's languages. English is bundled (it is also the fallback for any
 * missing text); every other language is its own file, loaded only when
 * someone uses it.
 *
 * To add a language: copy en.ts to <code>.ts and translate the values (keep
 * the keys and {placeholders}), add it below, and run `npm run i18n:check`.
 */
export const LANGUAGES = {
  ar: { name: 'العربية', dir: 'rtl', locale: 'ar-u-nu-latn', load: () => import('./ar') },
  en: { name: 'English', dir: 'ltr', locale: 'en', load: () => Promise.resolve({ default: en }) },
  ru: { name: 'Русский', dir: 'ltr', locale: 'ru', load: () => import('./ru') },
  es: { name: 'Español', dir: 'ltr', locale: 'es', load: () => import('./es') },
  pt: { name: 'Português', dir: 'ltr', locale: 'pt-BR', load: () => import('./pt') },
  fr: { name: 'Français', dir: 'ltr', locale: 'fr', load: () => import('./fr') },
} as const satisfies Record<
  string,
  // locale: for dates and numbers (Latin digits in Arabic read better in a mixed UI).
  { name: string; dir: 'rtl' | 'ltr'; locale: string; load: () => Promise<{ default: Partial<Dictionary> }> }
>;

export type Lang = keyof typeof LANGUAGES;

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && value in LANGUAGES;
}

/** The app language for a Telegram language code ("pt-br" -> pt), or null if not supported. */
export function langFromCode(code: string | null | undefined): Lang | null {
  const base = code?.toLowerCase().split(/[-_]/)[0];
  return isLang(base) ? base : null;
}
