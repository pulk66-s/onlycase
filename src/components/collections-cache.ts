import { api, type Collection, type MyCollection } from "./types";

/**
 * Cache of the Collection tab: what was already seen is shown again right away, then refreshed in the background.
 * In-flight requests are shared (no duplicates), and the details of the most recent collection arrive with the list.
 */
type Listing = { collections: MyCollection[]; first: Collection | null };
let listing: Listing | null = null;
const details = new Map<string, Collection>();
let inflightList: Promise<Listing> | null = null;
const inflightDetail = new Map<string, Promise<Collection>>();

export const cachedListing = () => listing;
export const cachedDetail = (slug: string) => details.get(slug) ?? null;

export function loadListing(): Promise<Listing> {
  inflightList ??= api<Listing>("/api/me/collections?first=1")
    .then((l) => { listing = l; if (l.first) details.set(l.first.series.slug, l.first); return l; })
    .finally(() => { inflightList = null; });
  return inflightList;
}

export function loadDetail(slug: string): Promise<Collection> {
  let p = inflightDetail.get(slug);
  if (!p) {
    p = api<Collection>(`/api/series/${slug}/collection`)
      .then((c) => { details.set(slug, c); return c; })
      .finally(() => inflightDetail.delete(slug));
    inflightDetail.set(slug, p);
  }
  return p;
}

/** A collection changed on this side (e.g. after a decraft): what is shown again later must be this copy. */
export const storeDetail = (c: Collection) => { details.set(c.series.slug, c); };

export const prefetchDetail = (slug: string) => { if (!details.has(slug)) void loadDetail(slug).catch(() => {}); };
