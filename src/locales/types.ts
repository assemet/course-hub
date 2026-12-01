import type en from './en';
import type { Entry } from './plural';

/** Every text key in the app (the keys of en.ts). */
export type TKey = keyof typeof en;

/**
 * A complete translation: exactly the keys of en.ts. A missing or extra key
 * fails the build (`npm run typecheck`), so a language can't ship half done.
 * While translating, use `Partial<Dictionary>`: missing texts show in English.
 */
export type Dictionary = Record<TKey, Entry>;
