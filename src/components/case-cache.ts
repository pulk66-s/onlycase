import { api, type CaseData } from "./types";

/**
 * Cache court des pages de tirage : survoler une carte lance le chargement, le clic affiche alors la page immédiatement.
 * Après un achat ou un changement de limite, `fresh` / `invalidateCases` forcent une donnée à jour.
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
