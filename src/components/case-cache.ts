import { api, type CaseData } from "./types";

/**
 * Short-lived cache of draw pages: hovering a card starts loading, so the click shows the page immediately.
 * After a purchase or a limit change, `fresh` / `invalidateCases` force up-to-date data.
 */
const TTL_MS = 20_000;
const cache = new Map<string, { at: number; promise: Promise<CaseData> }>();

export function loadCase(slug: string, fresh = false): Promise<CaseData> {
  const hit = cache.get(slug);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = api<CaseData>(`/api/cases/${slug}`);
  cache.set(slug, { at: Date.now(), promise });
  promise.catch(() => cache.delete(slug));
  return promise;
}

export const prefetchCase = (slug: string) => { void loadCase(slug).catch(() => {}); };
export const invalidateCases = () => cache.clear();
