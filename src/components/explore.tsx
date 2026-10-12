"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { CollectionView } from "./collection";
import { Pack } from "./pack";
import { SearchBar } from "./search-bar";
import { prefetchCase } from "./case-cache";
import { cachedDetail, cachedListing, loadDetail, loadListing, prefetchDetail } from "./collections-cache";
import { api, eur, type Collection, type CreatorPublic, type MarketCase, type MyCollection, type Photo } from "./types";

/** Preview card of a drop: cover, price, rarities. */
function CaseCard({ c, onOpen, onCreator }: { c: MarketCase; onOpen: (slug: string) => void; onCreator?: (handle: string) => void }) {
  return (
    <article className="mcase" onMouseEnter={() => prefetchCase(c.slug)} onFocus={() => prefetchCase(c.slug)} onTouchStart={() => prefetchCase(c.slug)}>
      <button className="mcase-cover" onClick={() => onOpen(c.slug)} aria-label={`View ${c.name}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" /> : <Pack title={c.series.title} still />}
        <span className="mcase-price">{eur(c.priceCents)}</span>
      </button>
      <div className="mcase-body">
        <h3>{c.name}</h3>
        <p className="note">
          {c.series.title} · {c.series.photoCount} {c.series.photoCount === 1 ? "photo" : "photos"}
          {onCreator && <> · <button className="auth-link inline" onClick={() => onCreator(c.creator.handle)}>{c.creator.displayName}</button></>}
        </p>
        <div className="dots">
          {c.tiers.filter((t) => t.count > 0).map((t) => (
            <span key={t.label} className="rate" style={{ "--c": t.color } as CSSProperties} title={t.label}><i className="dot" />{t.count} {t.label}</span>
          ))}
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => onOpen(c.slug)}>View · ×10 {eur(c.bundlePriceCents)}</button>
      </div>
    </article>
  );
}

export function ExploreView({ creatorHandle, onOpenCase, onOpenCreator, onMessage, onBack }: {
  creatorHandle: string | null; onOpenCase: (slug: string) => void; onOpenCreator: (handle: string) => void; onMessage: (handle: string) => void; onBack: () => void;
}) {
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [creator, setCreator] = useState<CreatorPublic | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      if (creatorHandle) setCreator(await api<CreatorPublic>(`/api/creators/${creatorHandle}`));
      else setCases((await api<{ cases: MarketCase[] }>("/api/cases")).cases);
    } catch (e) { setError((e as Error).message); }
  }, [creatorHandle]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  if (creatorHandle) {
    return (
      <>
        <section className="section">
          <button className="auth-link" onClick={onBack}>← All drops</button>
          {error && <p className="auth-msg error">{error}</p>}
          {creator && (
            <div className="profile-head">
              <div className="avatar">{creator.displayName.slice(0, 2).toUpperCase()}</div>
              <div>
                <h1>{creator.displayName} {creator.verified && <span className="status ok" title="Identity verified">✓ verified</span>}</h1>
                <p className="note">@{creator.handle}</p>
                {creator.bio && <p className="sub">{creator.bio}</p>}
                <button className="btn btn-outline btn-sm" onClick={() => onMessage(creator.handle)}>✉ Message</button>
              </div>
            </div>
          )}
        </section>
        <div className="mcases">
          {creator?.cases.length === 0 && <p className="section note">No drops on sale right now.</p>}
          {creator?.cases.map((c) => <CaseCard key={c.slug} c={c} onOpen={onOpenCase} />)}
        </div>
      </>
    );
  }

  return (
    <>
      <section className="section explore-hero">
        <div className="eyebrow">Explore</div>
        <h1>All drops</h1>
        <p className="sub">Pick a creator, pick a drop, and open a case: you get a random photo from their collection.</p>
        <SearchBar onSelect={onOpenCreator} />
        {error && <p className="auth-msg error">{error}</p>}
      </section>
      <div className="mcases">
        {cases === null && !error && <p className="section note">Loading…</p>}
        {cases?.length === 0 && <p className="section note">No drops on sale right now. Creators publish from the Studio tab.</p>}
        {cases?.map((c) => <CaseCard key={c.slug} c={c} onOpen={onOpenCase} onCreator={onOpenCreator} />)}
      </div>
    </>
  );
}

/** Collection tab: pick a collection (one per creator/series), then the photo grid. */
export function CollectionsTab({ version, onCraft, onView, onExplore }: {
  version: number;
  onCraft: (seriesSlug: string, c: Collection, p: Photo) => void;
  onView: (c: Collection, p: Photo) => void;
  onExplore: () => void;
}) {
  // Données déjà vues : affichées immédiatement, puis rafraîchies en arrière-plan.
  const [list, setList] = useState<MyCollection[] | null>(() => cachedListing()?.collections ?? null);
  const [slug, setSlug] = useState<string | null>(() => cachedListing()?.collections[0]?.slug ?? null);
  const [coll, setColl] = useState<Collection | null>(() => { const l = cachedListing(); return l?.first ?? null; });

  // Liste + détail de la plus récente en une seule requête.
  useEffect(() => {
    let alive = true;
    loadListing().then((l) => {
      if (!alive) return;
      setList(l.collections);
      setSlug((cur) => (cur && l.collections.some((c) => c.slug === cur) ? cur : l.collections[0]?.slug ?? null));
      if (l.first) setColl((cur) => (cur && cur.series.slug !== l.first!.series.slug ? cur : l.first));
    }).catch(() => alive && setList((cur) => cur ?? []));
    return () => { alive = false; };
  }, [version]);

  // Détail d'une autre collection (après un clic sur sa pastille) et rafraîchissement après un achat.
  useEffect(() => {
    if (!slug) return;
    let alive = true;
    loadDetail(slug).then((c) => alive && setColl(c)).catch(() => {});
    return () => { alive = false; };
  }, [slug, version]);

  if (list === null) return <CollectionSkeleton />;
  if (list.length === 0) {
    return (
      <section className="section">
        <h2>Your collection is empty</h2>
        <p className="sub">Open your first case to get a photo.</p>
        <button className="btn btn-primary" onClick={onExplore}>Explore drops</button>
      </section>
    );
  }
  return (
    <>
      <section className="section">
        <div className="filters">
          {list.map((c) => (
            <button key={c.slug} className={`fchip${slug === c.slug ? " on" : ""}`}
              onMouseEnter={() => prefetchDetail(c.slug)} onFocus={() => prefetchDetail(c.slug)}
              onClick={() => { setSlug(c.slug); setColl(cachedDetail(c.slug)); }}>
              {c.title} · {c.creator.displayName} <small>{c.owned}/{c.total}</small>
            </button>
          ))}
        </div>
      </section>
      {coll && coll.series.slug === slug
        ? <CollectionView coll={coll} onCraft={(p) => onCraft(coll.series.slug, coll, p)} onView={(p) => onView(coll, p)} />
        : <CollectionSkeleton grid />}
    </>
  );
}

function CollectionSkeleton({ grid = false }: { grid?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      {!grid && <section className="section"><div className="sk sk-line w40" /></section>}
      <section className="section"><div className="sk sk-line w30" /><div className="sk sk-line" /></section>
      <div className="grid">{Array.from({ length: 8 }, (_, i) => <div key={i} className="sk sk-tile" />)}</div>
    </div>
  );
}
