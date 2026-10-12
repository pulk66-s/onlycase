"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { CollectionView } from "./collection";
import { Pack } from "./pack";
import { SearchBar } from "./search-bar";
import { api, eur, type Collection, type CreatorPublic, type MarketCase, type MyCollection, type Photo } from "./types";

/** Aperçu d'une carte de tirage : couverture, prix, raretés. */
function CaseCard({ c, onOpen, onCreator }: { c: MarketCase; onOpen: (slug: string) => void; onCreator?: (handle: string) => void }) {
  return (
    <article className="mcase">
      <button className="mcase-cover" onClick={() => onOpen(c.slug)} aria-label={`Voir ${c.name}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" /> : <Pack title={c.series.title} still />}
        <span className="mcase-price">{eur(c.priceCents)}</span>
      </button>
      <div className="mcase-body">
        <h3>{c.name}</h3>
        <p className="note">
          {c.series.title} · {c.series.photoCount} photos
          {onCreator && <> · <button className="auth-link inline" onClick={() => onCreator(c.creator.handle)}>{c.creator.displayName}</button></>}
        </p>
        <div className="dots">
          {c.tiers.filter((t) => t.count > 0).map((t) => (
            <span key={t.label} className="rate" style={{ "--c": t.color } as CSSProperties} title={t.label}><i className="dot" />{t.count} {t.label}</span>
          ))}
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => onOpen(c.slug)}>Voir · ×10 {eur(c.bundlePriceCents)}</button>
      </div>
    </article>
  );
}

export function ExploreView({ creatorHandle, onOpenCase, onOpenCreator, onBack }: {
  creatorHandle: string | null; onOpenCase: (slug: string) => void; onOpenCreator: (handle: string) => void; onBack: () => void;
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
          <button className="auth-link" onClick={onBack}>← Tous les tirages</button>
          {error && <p className="auth-msg error">{error}</p>}
          {creator && (
            <div className="profile-head">
              <div className="avatar">{creator.displayName.slice(0, 2).toUpperCase()}</div>
              <div>
                <h1>{creator.displayName} {creator.verified && <span className="status ok" title="Identité vérifiée">✓ vérifié</span>}</h1>
                <p className="note">@{creator.handle}</p>
                {creator.bio && <p className="sub">{creator.bio}</p>}
              </div>
            </div>
          )}
        </section>
        <div className="mcases">
          {creator?.cases.length === 0 && <p className="section note">Aucun tirage en vente pour le moment.</p>}
          {creator?.cases.map((c) => <CaseCard key={c.slug} c={c} onOpen={onOpenCase} />)}
        </div>
      </>
    );
  }

  return (
    <>
      <section className="section explore-hero">
        <div className="eyebrow">Explorer</div>
        <h1>Tous les tirages</h1>
        <p className="sub">Choisis un créateur, un tirage, et ouvre une case : tu obtiens une photo au hasard de sa collection.</p>
        <SearchBar onSelect={onOpenCreator} />
        {error && <p className="auth-msg error">{error}</p>}
      </section>
      <div className="mcases">
        {cases === null && !error && <p className="section note">Chargement…</p>}
        {cases?.length === 0 && <p className="section note">Aucun tirage en vente pour le moment. Les créateurs publient depuis l’onglet « Créateur ».</p>}
        {cases?.map((c) => <CaseCard key={c.slug} c={c} onOpen={onOpenCase} onCreator={onOpenCreator} />)}
      </div>
    </>
  );
}

/** Onglet Collection : choix de la collection (une par créateur/série) puis grille des photos. */
export function CollectionsTab({ version, onCraft, onView, onExplore }: {
  version: number;
  onCraft: (seriesSlug: string, c: Collection, p: Photo) => void;
  onView: (c: Collection, p: Photo) => void;
  onExplore: () => void;
}) {
  const [list, setList] = useState<MyCollection[] | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  const [coll, setColl] = useState<Collection | null>(null);

  useEffect(() => {
    let alive = true;
    api<{ collections: MyCollection[] }>("/api/me/collections").then((r) => {
      if (!alive) return;
      setList(r.collections);
      setSlug((cur) => cur ?? r.collections[0]?.slug ?? null);
    }).catch(() => alive && setList([]));
    return () => { alive = false; };
  }, [version]);

  useEffect(() => {
    if (!slug) return;
    let alive = true;
    api<Collection>(`/api/series/${slug}/collection`).then((c) => alive && setColl(c)).catch(() => {});
    return () => { alive = false; };
  }, [slug, version]);

  if (list === null) return <p className="section note">Chargement…</p>;
  if (list.length === 0) {
    return (
      <section className="section">
        <h2>Ta collection est vide</h2>
        <p className="sub">Ouvre ta première case pour obtenir une photo.</p>
        <button className="btn btn-primary" onClick={onExplore}>Explorer les tirages</button>
      </section>
    );
  }
  return (
    <>
      <section className="section">
        <div className="filters">
          {list.map((c) => (
            <button key={c.slug} className={`fchip${slug === c.slug ? " on" : ""}`} onClick={() => { setSlug(c.slug); setColl(null); }}>
              {c.title} · {c.creator.displayName} <small>{c.owned}/{c.total}</small>
            </button>
          ))}
        </div>
      </section>
      {coll && coll.series.slug === slug && (
        <CollectionView coll={coll} onCraft={(p) => onCraft(coll.series.slug, coll, p)} onView={(p) => onView(coll, p)} />
      )}
      <p className="section note" hidden={!!coll}>Chargement…</p>
    </>
  );
}
