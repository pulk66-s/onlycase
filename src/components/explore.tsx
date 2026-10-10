"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { CollectionView } from "./collection";
import { Pack } from "./pack";
import { api, color, eur, RARITIES, type Collection, type CreatorPublic, type CreatorSummary, type MarketCase, type MyCollection, type Photo } from "./types";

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
          {RARITIES.filter((r) => c.rarityCounts[r] > 0).map((r) => (
            <span key={r} className="rate" style={{ "--c": color(r) } as CSSProperties}><i className="dot" />{c.rarityCounts[r]}</span>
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
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<CreatorSummary[] | null>(null);
  const seq = useRef(0); // ignore les réponses périmées quand on tape vite

  useEffect(() => {
    const id = ++seq.current;
    const q = query.trim();
    if (!q) { queueMicrotask(() => { if (id === seq.current) setFound(null); }); return; }
    const t = setTimeout(async () => {
      try {
        const r = await api<{ creators: CreatorSummary[] }>(`/api/creators?q=${encodeURIComponent(q)}`);
        if (id === seq.current) setFound(r.creators);
      } catch (e) { if (id === seq.current) setError((e as Error).message); }
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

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
      <section className="section">
        <div className="eyebrow">Explorer</div>
        <h1>Tous les tirages</h1>
        <p className="sub">Choisis un créateur, un tirage, et ouvre une case : tu obtiens une photo au hasard de sa collection.</p>
        <input
          type="search" className="creator-search" placeholder="Rechercher un créateur…" value={query}
          onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher un créateur"
        />
        {found && (found.length === 0 ? <p className="note">Aucun créateur ne correspond à « {query.trim()} ».</p> : (
          <ul className="creator-list">
            {found.map((c) => (
              <li key={c.handle}>
                <button className="creator-row" onClick={() => onOpenCreator(c.handle)}>
                  <span className="avatar sm">{c.displayName.slice(0, 2).toUpperCase()}</span>
                  <span className="creator-name">
                    <b>{c.displayName}{c.verified && <i className="vbadge" title="Identité vérifiée">✓</i>}</b>
                    <small>@{c.handle}</small>
                  </span>
                  <small className="creator-meta">{c.seriesCount} série{c.seriesCount > 1 ? "s" : ""}</small>
                </button>
              </li>
            ))}
          </ul>
        ))}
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
