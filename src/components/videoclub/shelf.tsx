"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import { useEffect, useState } from "react";
import { api, tierOf, type CaseData, type Collection, type MyCollection, type Photo } from "../types";
import { frameNo, Media } from "../lab/shared";
import { designOf } from "./parts";
import { clean, hrefOf, type Job } from "./shared";

/** The shelf at home: one row of boxes per series, the gaps left where a photo is still missing. */
export function Shelf({ slug, version, onCraft }: { slug: string | null; version: number; onCraft: (j: Omit<Job, "id">) => void }) {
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

  if (!list) return <p className="vc-wait">On fait la poussière…</p>;
  if (!list.length) {
    return (
      <section className="vc-empty">
        <h1 className="vc-placard">Mon étagère</h1>
        <p>Rien sur l&apos;étagère. Chaque cassette louée vient se ranger ici, à sa place dans la série.</p>
        <a className="vc-btn vc-btn-hot" href={hrefOf({ v: "store" })}>Aller aux rayons</a>
      </section>
    );
  }
  const active = slug ?? list[0].slug;

  return (
    <section className="vc-home">
      <header className="vc-home-head">
        <h1 className="vc-placard">Mon étagère</h1>
        <p>{list.length} {list.length > 1 ? "séries commencées" : "série commencée"}</p>
      </header>
      <nav className="vc-tapes-tabs" aria-label="Séries">
        {list.map((c) => (
          <a key={c.slug} href={hrefOf({ v: "shelf", slug: c.slug })} aria-current={c.slug === active ? "page" : undefined}>
            <b>{c.title}</b><small>{c.owned}/{c.total} · {clean(c.creator.displayName)}</small>
          </a>
        ))}
      </nav>

      {col && (
        <div className="vc-home-main">
          <header className="vc-home-series">
            <h2>{col.series.title}</h2>
            <p>{col.owned}/{col.total} photos · {col.shardBalance} éclats</p>
            {col.completedAt && <span className="vc-done vc-done-big">Série complète</span>}
          </header>
          <SeriesShelf col={col} />
          {col.craftCases.length > 0 && (
            <div className="vc-loyalty">
              <div className="vc-loyalty-card">
                <p className="vc-loyalty-title">Carte de fidélité</p>
                <p className="vc-loyalty-sub">{col.series.title}</p>
                <div className="vc-holes" aria-label={`${col.shardBalance} éclats`}>
                  {Array.from({ length: Math.min(20, Math.max(10, col.craftCases[0].cost)) }, (_, i) => <i key={i} className={i < col.shardBalance ? "on" : ""} />)}
                </div>
                <p className="vc-loyalty-bal"><b>{col.shardBalance}</b> éclats</p>
              </div>
              <div className="vc-loyalty-offers">
                {col.craftCases.map((k) => (
                  <button key={k.slug} className="vc-btn" disabled={col.shardBalance < k.cost}
                    onClick={() => onCraft({ kind: "craft", slug: k.slug, quantity: 1, seriesSlug: col.series.slug, seriesTitle: col.series.title, caseName: k.name })}>
                    Location offerte<small>{k.name} · {k.cost} éclats{col.shardBalance < k.cost ? `, il en manque ${k.cost - col.shardBalance}` : ""}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** A series face-out on the shelf: owned photos as boxes (stacked when doubled), missing ones as dusty gaps. */
export function SeriesShelf({ col, previews = [] }: { col: Collection; previews?: CaseData["previews"] }) {
  const [tv, setTv] = useState<Photo | null>(null);
  const teaser = new Map(previews.map((p) => [p.id, p.previewUrl]));
  const d = designOf(col.series.slug);

  return (
    <>
      <ul className="vc-homeshelf" style={{ "--bg": d.bg, "--ink": d.ink, "--band": d.band } as React.CSSProperties}>
        {col.photos.map((p) => {
          const t = tierOf(col.tiers, p.rarity);
          const owned = p.quantity > 0;
          const src = owned && !p.removed ? p.thumbUrl ?? p.imageUrl : null;
          const blur = !owned ? teaser.get(p.id) : undefined;
          return (
            <li key={p.id} className={`vc-slot${owned ? " is-owned" : ""}${p.isBonus ? " is-bonus" : ""}`} style={{ "--tc": t.color } as React.CSSProperties}>
              {owned ? (
                <button type="button" className={`vc-mini${p.quantity > 1 ? " is-stack" : ""}`} disabled={!src} onClick={() => setTv(p)} aria-label={`${p.title}, ${t.label}${p.quantity > 1 ? `, ${p.quantity} copies` : ""}`}>
                  <span className="vc-mini-band">N° {frameNo(p.number)}</span>
                  <span className="vc-mini-art">
                    {src ? <Media src={src} kind={p.thumbUrl ? "image" : p.kind} alt="" /> : <span className="vc-mini-gone">Retirée</span>}
                  </span>
                  <span className="vc-mini-title">{p.title}</span>
                  <span className="vc-mini-tier">{t.label}</span>
                  {p.quantity > 1 && <span className="vc-sticker vc-sticker-dup">×{p.quantity}</span>}
                  {p.isBonus && <span className="vc-sticker vc-sticker-gold">Collector</span>}
                </button>
              ) : (
                <div className="vc-gap" aria-label={`N° ${frameNo(p.number)}, ${t.label}, pas encore louée`}>
                  {blur && <img src={blur} alt="" draggable={false} />}
                  <span className="vc-gap-no">{frameNo(p.number)}</span>
                  <span className="vc-gap-tier">{t.label}</span>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {tv && tv.imageUrl && <TvStill photo={tv} tier={tierOf(col.tiers, tv.rarity)} onClose={() => setTv(null)} />}
    </>
  );
}

/** A photo on the living-room TV, paused, with the VCR's on-screen display. */
function TvStill({ photo, tier, onClose }: { photo: Photo; tier: { label: string; color: string }; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="vc-modal-wrap vc-tvwrap" role="dialog" aria-modal="true" aria-label={photo.title} onClick={onClose}>
      <div className="vc-tv" onClick={(e) => e.stopPropagation()}>
        <div className="vc-tv-screen">
          <Media className="vc-tv-img" src={photo.imageUrl!} kind={photo.kind} alt={photo.title} />
          <span className="vc-osd vc-osd-tl">PAUSE ‖</span>
          <span className="vc-osd vc-osd-tr">N° {frameNo(photo.number)}</span>
          <span className="vc-osd vc-osd-bl">{photo.title}{photo.quantity > 1 ? ` ×${photo.quantity}` : ""}</span>
          <span className="vc-osd vc-osd-br" style={{ color: tier.color }}>{tier.label}</span>
          <span className="vc-scan" aria-hidden="true" />
        </div>
        <div className="vc-tv-foot"><span className="vc-tv-brand">Télévision couleur</span><button type="button" className="vc-btn" onClick={onClose}>Arrêt ■</button></div>
      </div>
    </div>
  );
}
