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
  ar: { name: 'العربية', dir: 'rtl', load: () => import('./ar') },
  en: { name: 'English', dir: 'ltr', load: () => Promise.resolve({ default: en }) },
} as const satisfies Record<string, { name: string; dir: 'rtl' | 'ltr'; load: () => Promise<{ default: Partial<Dictionary> }> }>;

export type Lang = keyof typeof LANGUAGES;

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && value in LANGUAGES;
}
