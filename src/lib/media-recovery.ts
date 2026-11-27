/**
 * Recovery of expired signed media URLs (flag `privateMedia`), shared by every page: see src/components/media-recovery.tsx.
 * Pure part, unit tested: which URLs are signed photo URLs, and the one-retry-per-URL guard.
 */

/** `/api/photos/<id>/image[?size=thumb]&exp=…&sig=…` (absolute or relative) → the photo and size; anything else → null. */
export function signedPhotoOf(src: string | null | undefined): { id: string; size: "full" | "thumb" } | null {
  if (!src) return null;
  const m = /\/api\/photos\/([A-Za-z0-9_-]+)\/image\?(size=thumb&)?exp=\d+&sig=[\w-]+$/.exec(src);
  return m ? { id: m[1], size: m[2] ? "thumb" : "full" } : null;
}

/** Remembers the URLs already retried (failed ones and their replacements): each URL gets one retry, so no loop. */
export function retryGuard() {
  const seen = new Set<string>();
  return {
    /** True the first time a URL fails; false afterwards (and for a URL that is itself a replacement). */
    claim(url: string) {
      if (seen.has(url)) return false;
      seen.add(url);
      return true;
    },
    remember(url: string) { seen.add(url); },
  };
}
