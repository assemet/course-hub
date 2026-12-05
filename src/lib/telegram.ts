export interface TelegramUserData {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  language_code?: string;
}

interface TelegramWebApp {
  initData: string;
  initDataUnsafe: {
    user?: TelegramUserData;
    start_param?: string;
  };
  platform?: string;
  ready: () => void;
  expand: () => void;
  close: () => void;
  setHeaderColor: (color: string) => void;
  setBackgroundColor: (color: string) => void;
  themeParams: Record<string, string>;
  colorScheme: 'light' | 'dark';
  viewportHeight: number;
  viewportStableHeight: number;
  BackButton: {
    show: () => void;
    hide: () => void;
    onClick: (cb: () => void) => void;
    offClick: (cb: () => void) => void;
  };
  MainButton: {
    setText: (text: string) => void;
    show: () => void;
    hide: () => void;
    onClick: (cb: () => void) => void;
    offClick: (cb: () => void) => void;
  };
  openTelegramLink: (url: string) => void;
  openLink: (url: string) => void;
  version?: string;
  isVersionAtLeast?: (version: string) => boolean;
  onEvent?: (event: string, handler: () => void) => void;
  offEvent?: (event: string, handler: () => void) => void;
  /** Bot API 6.9+: asks the user to let the bot message them. */
  requestWriteAccess?: (callback?: (granted: boolean) => void) => void;
  /** Bot API 6.1+: shows a payment form for an invoice link. */
  openInvoice?: (url: string, callback?: (status: InvoiceStatus) => void) => void;
  HapticFeedback: {
    impactOccurred: (style: string) => void;
    notificationOccurred: (type: string) => void;
    selectionChanged: () => void;
  };
}

declare global {
  interface Window {
    Telegram?: {
      WebApp: TelegramWebApp;
    };
  }
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window !== 'undefined' && window.Telegram?.WebApp) {
    return window.Telegram.WebApp;
  }
  return null;
}

export function getTelegramUser(): TelegramUserData | null {
  const tg = getTelegramWebApp();
  if (tg?.initDataUnsafe?.user) {
    return tg.initDataUnsafe.user;
  }
  return null;
}

/** Raw signed initData string; must be verified server-side, never trusted as-is. */
export type InvoiceStatus = 'paid' | 'cancelled' | 'failed' | 'pending';

/** Opens Telegram's payment form; resolves with the result (null outside Telegram). */
export function openInvoice(url: string): Promise<InvoiceStatus | null> {
  const tg = getTelegramWebApp();
  if (!tg?.openInvoice) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      tg.openInvoice!(url, (status) => resolve(status));
    } catch {
      resolve('failed');
    }
  });
}

export function getTelegramInitData(): string {
  return getTelegramWebApp()?.initData ?? '';
}

export function getTelegramStartParam(): string | null {
  return getTelegramWebApp()?.initDataUnsafe?.start_param ?? null;
}

export function isRunningInTelegram(): boolean {
  // The Telegram WebApp script is only injected by Telegram clients
  // (ios, android, web, desktop). Its mere presence confirms we're inside
  // Telegram — do NOT require platform, initData, or initDataUnsafe.user to
  // be populated, since those can be empty on Web/Desktop depending on how
  // the app was launched.
  return getTelegramWebApp() !== null;
}

export function initTelegramWebApp(): void {
  const tg = getTelegramWebApp();
  if (tg) {
    tg.ready();
    tg.expand();
    // Header/background colors follow the app theme; see src/lib/theme.tsx.
  }
}

export function hapticFeedback(type: 'light' | 'medium' | 'heavy' | 'success' | 'error' | 'warning' = 'light'): void {
  const tg = getTelegramWebApp();
  if (!tg?.HapticFeedback) return;
  if (type === 'success' || type === 'error' || type === 'warning') {
    tg.HapticFeedback.notificationOccurred(type);
  } else {
    tg.HapticFeedback.impactOccurred(type);
  }
}

/** Returns a normalized http(s) URL, or null for anything else (javascript:, data:, ...). */
export function sanitizeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function isTelegramLink(url: string): boolean {
  const host = new URL(url).hostname;
  return host === 't.me' || host === 'telegram.me' || host.endsWith('.t.me');
}

export function openExternalLink(url: string): void {
  const safe = sanitizeUrl(url);
  if (!safe) return;
  const tg = getTelegramWebApp();
  if (tg) {
    tg.openLink(safe);
  } else {
    window.open(safe, '_blank', 'noopener,noreferrer');
  }
}

/**
 * Asks the user to allow the bot to message them (needed before the bot can
 * send them files if they never started a chat with it).
 * Resolves false when unsupported or declined.
 */
export function requestBotWriteAccess(): Promise<boolean> {
  const tg = getTelegramWebApp();
  if (!tg?.requestWriteAccess) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      tg.requestWriteAccess!((granted) => resolve(granted));
    } catch {
      resolve(false);
    }
  });
}

export function openTelegramLink(url: string): void {
  const safe = sanitizeUrl(url);
  if (!safe) return;
  const tg = getTelegramWebApp();
  // openTelegramLink only accepts t.me links; anything else goes to the browser.
  if (tg && isTelegramLink(safe)) {
    tg.openTelegramLink(safe);
  } else {
    openExternalLink(safe);
  }
}

/**
 * Calls `cb` when the user comes back to the Mini App (e.g. from the chat with
 * the bot, where they may have marked a lesson as finished). Returns a cleanup.
 */
export function onAppResume(cb: () => void): () => void {
  const tg = getTelegramWebApp();
  const onVisible = () => {
    if (document.visibilityState === 'visible') cb();
  };
  document.addEventListener('visibilitychange', onVisible);
  // Bot API 8.0+: the Mini App was brought back from minimized.
  tg?.onEvent?.('activated', cb);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    tg?.offEvent?.('activated', cb);
  };
}
