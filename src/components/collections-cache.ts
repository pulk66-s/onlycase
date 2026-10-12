import { api, type Collection, type MyCollection } from "./types";

/**
 * Cache de l'onglet Collection : on ré-affiche tout de suite ce qu'on a déjà vu, puis on rafraîchit en arrière-plan.
 * Les requêtes en cours sont partagées (pas de doublon), et le détail de la collection la plus récente arrive avec la liste.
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

export const prefetchDetail = (slug: string) => { if (!details.has(slug)) void loadDetail(slug).catch(() => {}); };
