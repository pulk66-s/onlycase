"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import { useEffect, useState, type CSSProperties } from "react";
import { api, tierOf, type CaseData, type Collection, type CraftCase, type MyCollection, type Photo, type TierRef } from "../types";
import { frameNo, Media } from "../lab/shared";
import { Box, hrefOf, Sparkles, Star, variantOf } from "./kit";

/* ---------- The album grid (a series, owned photos shown, the others waiting) ---------- */

export function AlbumGrid({ photos, tiers, previews = [], onOpen }: { photos: Photo[]; tiers: TierRef[]; previews?: CaseData["previews"]; onOpen: (p: Photo) => void }) {
  const teaser = new Map(previews.map((p) => [p.id, p.previewUrl]));
  return (
    <ol className="skb-grid">
      {photos.map((p) => {
        const owned = p.quantity > 0;
        const src = owned && !p.removed ? p.thumbUrl ?? p.imageUrl : null;
        const t = tierOf(tiers, p.rarity);
        const blur = !owned ? teaser.get(p.id) : undefined;
        return (
          <li key={p.id} className={`skb-pic${owned ? " is-owned" : ""}`} style={{ "--tc": t.color } as CSSProperties}>
            {src ? (
              <button className="skb-pic-frame" onClick={() => onOpen(p)} aria-label={`Agrandir ${p.title}`}>
                <Media src={src} kind={p.thumbUrl ? "image" : p.kind} alt="" />
              </button>
            ) : (
              <div className="skb-pic-frame is-empty">
                {blur && <img className="skb-pic-teaser" src={blur} alt="" draggable={false} />}
                <span>{owned ? "photo retirée" : "?"}</span>
              </div>
            )}
            <p className="skb-pic-cap">
              <b>#{frameNo(p.number)}</b> {owned ? p.title : "pa encore"}
            </p>
            <p className="skb-pic-tier"><i />{t.label}</p>
            {p.quantity > 1 && <span className="skb-sticker skb-sticker-dup">x{p.quantity}</span>}
            {p.isBonus && <span className="skb-sticker skb-sticker-bonus">BONUS</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** A photo opened in its own little window. */
export function Lightbox({ photo, tier, onClose }: { photo: Photo; tier: TierRef; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!photo.imageUrl) return null;
  return (
    <div className="skb-veil" role="dialog" aria-modal="true" aria-label={photo.title} onClick={onClose}>
      <div className="skb-window skb-lightbox" style={{ "--tc": tier.color } as CSSProperties} onClick={(e) => e.stopPropagation()}>
        <header className="skb-window-bar">
          <span>#{frameNo(photo.number)} {photo.title}</span>
          <button onClick={onClose} aria-label="Fermer">x</button>
        </header>
        <div className="skb-lightbox-img"><Media src={photo.imageUrl} kind={photo.kind} alt={photo.title} /></div>
        <p className="skb-lightbox-cap"><i />{tier.label}{photo.quantity > 1 ? ` · je l'ai en ${photo.quantity} exemplaires` : ""}</p>
      </div>
    </div>
  );
}

/* ---------- My album page ---------- */

export function Album({ slug, version, onCraft }: { slug: string | null; version: number; onCraft: (k: CraftCase, c: Collection) => void }) {
  const [list, setList] = useState<MyCollection[] | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [open, setOpen] = useState<Photo | null>(null);

  useEffect(() => {
    api<{ collections: MyCollection[]; first: Collection | null }>(`/api/me/collections${slug ? "" : "?first=1"}`)
      .then((r) => { setList(r.collections); if (!slug) setCol(r.first); })
      .catch(() => setList([]));
  }, [slug, version]);
  useEffect(() => {
    if (slug) api<Collection>(`/api/series/${slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [slug, version]);

  if (!list) return <p className="skb-wait">chargement de ton album...</p>;
  if (!list.length) {
    return (
      <Box title="Mon album" className="skb-empty">
        <p>Ton album est tout vide :&apos;(</p>
        <p>Chaque photo que tu as vient se coller ici, à sa place dans la série.</p>
        <a className="skb-btn" href={hrefOf({ v: "home" })}>Trouver un blog</a>
      </Box>
    );
  }
  const active = slug ?? list[0].slug;
  const top8 = col
    ? col.photos
      .filter((p) => p.quantity > 0 && !p.removed)
      .map((p) => ({ p, rank: col.tiers.findIndex((t) => t.key === p.rarity) }))
      .sort((a, b) => b.rank - a.rank || b.p.quantity - a.p.quantity || a.p.number - b.p.number)
      .slice(0, 8)
    : [];

  return (
    <div className="skb-album">
      <nav className="skb-tabs" aria-label="Mes séries">
        {list.map((c) => (
          <a key={c.slug} href={hrefOf({ v: "album", slug: c.slug })} aria-current={c.slug === active ? "page" : undefined}>
            {c.title} <small>{c.owned}/{c.total}</small>
          </a>
        ))}
      </nav>

      {col && (
        <>
          <Box title={<>Mon Top 8 <small>· {col.series.title}</small></>} className="skb-top8">
            <ol className="skb-top8-grid">
              {top8.map(({ p }, i) => {
                const t = tierOf(col.tiers, p.rarity);
                return (
                  <li key={p.id} style={{ "--tc": t.color } as CSSProperties}>
                    <button onClick={() => setOpen(p)} aria-label={`Agrandir ${p.title}`}>
                      <Media src={p.thumbUrl ?? p.imageUrl ?? ""} kind={p.thumbUrl ? "image" : p.kind} alt="" />
                      <span className="skb-top8-rank">{i + 1}</span>
                    </button>
                    <span className="skb-top8-name">{p.title}</span>
                  </li>
                );
              })}
              {Array.from({ length: 8 - top8.length }, (_, i) => <li key={`e${i}`} className="is-empty"><span>?</span></li>)}
            </ol>
          </Box>

          <Box title={<>Album : {col.owned}/{col.total} photos{col.completedAt && <span className="skb-complete">COMPLET !!<Sparkles n={5} /></span>}</>}>
            <AlbumGrid photos={col.photos} tiers={col.tiers} onOpen={setOpen} />
          </Box>

          <Box title="Mes paillettes" className="skb-craft">
            <p className="skb-paillettes"><Star /><b>{col.shardBalance}</b> paillettes dans cette série <small>(chaque photo en double en donne)</small></p>
            {col.craftCases.length > 0 && (
              <ul className="skb-craft-list">
                {col.craftCases.map((k) => {
                  const missing = k.cost - col.shardBalance;
                  return (
                    <li key={k.slug}>
                      <button className="skb-btn" disabled={missing > 0} onClick={() => onCraft(k, col)}>
                        Échanger {k.cost} paillettes
                      </button>
                      <span>contre 1 com gratuit <b>{variantOf(k.name)}</b>{missing > 0 && <em> (il en manque {missing})</em>}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Box>
        </>
      )}

      {open && col && <Lightbox photo={open} tier={tierOf(col.tiers, open.rarity)} onClose={() => setOpen(null)} />}
    </div>
  );
}
