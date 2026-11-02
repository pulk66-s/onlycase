"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { api, tierOf, type Collection, type CraftCase, type MyCollection, type Photo, type TierRef } from "../types";
import { Circle, hash, hrefOf, Media, no, Page, Ransom, rnd, Scissors, spotOf, Tape } from "./shared";

/** The collection as collage pages, one per series: the photos pasted with tape, pencil outlines where some are missing. */
export function Collages({ slug, version, folio, onCraft }: { slug: string | null; version: number; folio: number; onCraft: (k: CraftCase, c: Collection, spot: string) => void }) {
  const [list, setList] = useState<MyCollection[] | null>(null);
  const [col, setCol] = useState<Collection | null>(null);

  useEffect(() => {
    api<{ collections: MyCollection[]; first: Collection | null }>(`/api/me/collections${slug ? "" : "?first=1"}`)
      .then((r) => { setList(r.collections); if (!slug) setCol(r.first); })
      .catch(() => setList([]));
  }, [slug, version]);
  useEffect(() => {
    if (slug) api<Collection>(`/api/series/${slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [slug, version]);

  if (!list) return <p className="z-wait">Découpage en cours…</p>;
  if (!list.length) {
    return (
      <div className="z-spread">
        <Page side="single" folio={folio} className="z-empty">
          <Ransom text="Mes collages" />
          <p className="z-typed">Rien à coller pour l&apos;instant. Les photocopies que tu tires viennent se ranger ici, série par série.</p>
          <a className="z-btn z-btn-ink" href={hrefOf({ v: "sommaire" })}>Ouvrir le sommaire</a>
        </Page>
      </div>
    );
  }
  const active = slug ?? list[0].slug;
  const current = list.find((c) => c.slug === active);
  const spot = spotOf(current?.creator.handle ?? active);

  return (
    <div className="z-spread" style={{ "--spot": spot } as CSSProperties}>
      <Page side="left" folio={folio} className="z-col-index">
        <Ransom text="Mes collages" />
        <p className="z-kicker">{list.length} {list.length > 1 ? "séries entamées" : "série entamée"}</p>
        <ol className="z-col-list">
          {list.map((c) => (
            <li key={c.slug} style={{ "--rot": `${(rnd(hash(c.slug), 1) - 0.5) * 3}deg` } as CSSProperties}>
              <a href={hrefOf({ v: "collage", slug: c.slug })} aria-current={c.slug === active ? "page" : undefined}>
                <span className="z-col-count">{c.owned}/{c.total}</span>
                <span className="z-col-name"><b>{c.title}</b><small>{c.creator.displayName.replace(/^\[Bot\]\s*/, "")}</small></span>
                {c.slug === active && <Circle />}
              </a>
            </li>
          ))}
        </ol>

        {col && (
          <div className="z-shards">
            <p className="z-hand">{col.shardBalance} éclats dans la boîte à chaussures</p>
            {col.craftCases.map((k) => {
              const short = k.cost - col.shardBalance;
              return (
                <button key={k.slug} className="z-coupon z-coupon-small" disabled={short > 0} onClick={() => onCraft(k, col, spot)}>
                  <Scissors />
                  <span className="z-coupon-kind">Bon d&apos;échange</span>
                  <b>1 copie gratuite</b>
                  <span className="z-coupon-price">{k.cost} éclats</span>
                  <small>{short > 0 ? `il en manque ${short}` : k.name}</small>
                </button>
              );
            })}
          </div>
        )}
      </Page>

      <Page side="right" folio={folio + 1} className="z-col-page">
        {col ? <Collage col={col} /> : <p className="z-wait">Découpage en cours…</p>}
      </Page>
    </div>
  );
}

function Collage({ col }: { col: Collection }) {
  const [big, setBig] = useState<Photo | null>(null);

  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setBig(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [big]);

  return (
    <>
      <header className="z-col-head">
        <Ransom as="h2" text={col.series.title} />
        <p className="z-kicker">{col.owned}/{col.total} collées</p>
        {col.completedAt && <span className="z-stamp-done">Complète</span>}
      </header>
      <ul className="z-collage">
        {col.photos.map((p) => <Cutout key={p.id} p={p} tier={tierOf(col.tiers, p.rarity)} onOpen={() => setBig(p)} />)}
      </ul>
      {big && big.imageUrl && (
        <div className="z-light" role="dialog" aria-modal="true" aria-label={big.title} onClick={() => setBig(null)}>
          <figure className="z-light-print">
            <Media className="z-light-img" src={big.imageUrl} kind={big.kind} alt={big.title} />
            <Tape className="t1" /><Tape className="t2" />
            <figcaption>
              <span>n°{no(big.number)}, {big.title}</span>
              <span>{tierOf(col.tiers, big.rarity).label}{big.quantity > 1 ? `, ×${big.quantity}` : ""}</span>
            </figcaption>
          </figure>
          <button className="z-btn z-light-close" onClick={() => setBig(null)}>Fermer</button>
        </div>
      )}
    </>
  );
}

/** One photo of the collage: pasted with tape if owned, a pencil outline with its number if not. */
function Cutout({ p, tier, onOpen }: { p: Photo; tier: TierRef; onOpen: () => void }) {
  const s = hash(p.id);
  const owned = p.quantity > 0;
  const src = owned && !p.removed ? p.thumbUrl ?? p.imageUrl : null;
  const style = { "--rot": `${(rnd(s, 1) - 0.5) * 9}deg`, "--tape": `${(rnd(s, 2) - 0.5) * 30}deg`, "--tx": `${(rnd(s, 3) - 0.5) * 30}%`, "--tc": tier.color } as CSSProperties;
  return (
    <li className={`z-cut${owned ? " is-owned" : ""}${p.isBonus ? " is-bonus" : ""}${p.removed ? " is-removed" : ""}`} style={style}>
      {src ? (
        <button className="z-cut-photo" onClick={onOpen} aria-label={`Voir ${p.title}`}>
          <Media src={src} kind={p.thumbUrl ? "image" : p.kind} alt="" />
          <Tape />
        </button>
      ) : owned ? (
        <div className="z-cut-photo z-cut-censored"><span>Retirée</span><Tape /></div>
      ) : (
        <div className="z-cut-hole" aria-label={`n°${no(p.number)}, manquante`}><span>#{no(p.number)}</span></div>
      )}
      <span className="z-cut-cap"><i style={{ background: tier.color }} title={tier.label} />n°{no(p.number)}{owned ? ` ${p.title}` : ""}</span>
      {p.quantity > 1 && <span className="z-cut-dup">×{p.quantity}</span>}
      {p.isBonus && <span className="z-cut-bonus">bonus</span>}
    </li>
  );
}
