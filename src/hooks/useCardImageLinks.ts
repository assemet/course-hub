import { useEffect, useState } from 'react';
import { cardImageLinks } from '@/lib/flashcardService';

/**
 * Viewable links for card pictures. Links are fetched in one request for the
 * whole list; a picture whose link can't be fetched simply isn't shown.
 */
export function useCardImageLinks(paths: Array<string | null | undefined>): Map<string, string> {
  const [links, setLinks] = useState<Map<string, string>>(new Map());
  const key = [...new Set(paths.filter(Boolean))].sort().join('|');

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    cardImageLinks(key.split('|'))
      .then((found) => !cancelled && setLinks(found))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [key]);

  return links;
}
