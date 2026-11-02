"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import { useEffect, useRef, useState } from "react";
import { api, tierOf, type CaseData, type Collection, type CraftCase, type MyCollection, type Photo, type TierRef } from "../types";
import { frameNo, hrefOf, Mark, Media } from "./shared";

/** The collection as contact sheets, one per series, with the photos still to draw left unexposed. */
export function Sheets({ slug, version, onCraft }: { slug: string | null; version: number; onCraft: (k: CraftCase, c: Collection) => void }) {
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

  if (!list) return <p className="lab-wait">Chargement des planches</p>;
  if (!list.length) {
    return (
      <section className="sheets-empty">
        <h1 className="display">Planches</h1>
        <p className="lede">Aucune planche. Chaque photo développée vient se ranger ici, à sa place dans la série.</p>
        <a className="btn-develop" href={hrefOf({ v: "rolls" })}><span>Choisir une bobine</span></a>
      </section>
    );
  }
  const active = slug ?? list[0].slug;

  return (
    <section>
      <header className="page-head">
        <h1 className="display">Planches</h1>
        <p className="kicker">{list.length} {list.length > 1 ? "séries entamées" : "série entamée"}</p>
      </header>
      <div className="sheets">
        <aside className="sheet-index">
          <ol>
            {list.map((c) => (
              <li key={c.slug}>
                <a href={hrefOf({ v: "sheets", slug: c.slug })} aria-current={c.slug === active ? "page" : undefined}>
                  <span className="idx-count">{c.owned}/{c.total}</span>
                  <span className="idx-name"><b>{c.title}</b><small>{c.creator.displayName}</small></span>
                  {c.slug === active && <Mark />}
                </a>
              </li>
            ))}
          </ol>
        </aside>

        {col && (
          <div className="sheet-main">
            <header className="sheet-head">
              <h2 className="display">{col.series.title}</h2>
              {col.completedAt && <span className="sheet-done">complète<Mark /></span>}
              <p className="kicker">{col.owned}/{col.total} poses ▸ {col.shardBalance} éclats</p>
            </header>
            <ContactSheet photos={col.photos} tiers={col.tiers} />
            {col.craftCases.length > 0 && (
              <div className="craft-row">
                <p className="kicker">Tirage aux éclats</p>
                {col.craftCases.map((k) => (
                  <button key={k.slug} className="btn-line" disabled={col.shardBalance < k.cost} onClick={() => onCraft(k, col)}>
                    <span>{k.name}</span><small>{k.cost} éclats{col.shardBalance < k.cost ? `, il en manque ${k.cost - col.shardBalance}` : ""}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

type Lens = { x: number; y: number; fx: number; fy: number; w: number; h: number; src: string };
const LENS = 190, ZOOM = 2.6;

/** A contact sheet on black film. A loupe follows the pointer over the developed frames; a click shows the print. */
export function ContactSheet({ photos, tiers, previews = [] }: { photos: Photo[]; tiers: TierRef[]; previews?: CaseData["previews"] }) {
  const box = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState<Lens | null>(null);
  const [print, setPrint] = useState<Photo | null>(null);
  const teaser = new Map(previews.map((p) => [p.id, p.previewUrl]));

  useEffect(() => {
    if (!print) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPrint(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [print]);

  const look = (e: React.MouseEvent<HTMLElement>, src: string) => {
    if (!box.current || !matchMedia("(pointer: fine)").matches) return;
    const f = e.currentTarget.getBoundingClientRect(), b = box.current.getBoundingClientRect();
    setLens({ x: e.clientX - b.left, y: e.clientY - b.top, fx: e.clientX - f.left, fy: e.clientY - f.top, w: f.width, h: f.height, src });
  };

  return (
    <>
      <div className="contact" ref={box} onMouseLeave={() => setLens(null)}>
        {photos.map((p) => {
          const src = !p.removed && p.quantity > 0 ? p.thumbUrl ?? p.imageUrl : null;
          const t = tierOf(tiers, p.rarity);
          const blur = !src ? teaser.get(p.id) : undefined;
          return (
            <figure
              key={p.id}
              className={`cframe${src ? " is-owned" : ""}${p.isBonus ? " is-bonus" : ""}`}
              onMouseMove={src && (p.thumbUrl || p.kind === "image") ? (e) => look(e, src) : undefined}
              onMouseLeave={() => setLens(null)}
            >
              {src ? (
                <button className="cframe-img" onClick={() => setPrint(p)} aria-label={`Voir ${p.title}`}>
                  <Media src={src} kind={p.thumbUrl ? "image" : p.kind} alt="" />
                </button>
              ) : (
                <div className="cframe-img">{blur && <img className="teaser" src={blur} alt="" draggable={false} />}</div>
              )}
              <figcaption>
                <span>{frameNo(p.number)}{p.isBonus ? "B" : "A"}</span>
                <i style={{ background: t.color }} title={t.label} />
              </figcaption>
              {p.quantity > 1 && <span className="grease dup">×{p.quantity}</span>}
              {p.isBonus && <span className="grease bonus">bonus</span>}
            </figure>
          );
        })}
        {lens && (
          <div className="loupe" style={{ left: lens.x - LENS / 2, top: lens.y - LENS / 2 }} aria-hidden="true">
            <div style={{ width: lens.w, height: lens.h, left: LENS / 2 - lens.fx, top: LENS / 2 - lens.fy, transformOrigin: `${lens.fx}px ${lens.fy}px`, transform: `scale(${ZOOM})` }}>
              <img src={lens.src} alt="" draggable={false} />
            </div>
          </div>
        )}
      </div>

      {print && print.imageUrl && (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label={print.title} onClick={() => setPrint(null)}>
          <figure className="print lightbox-print">
            <div className="print-paper"><Media src={print.imageUrl} kind={print.kind} alt={print.title} /></div>
            <figcaption className="grease">N° {frameNo(print.number)}, {print.title}{print.quantity > 1 ? `, ×${print.quantity}` : ""}</figcaption>
          </figure>
        </div>
      )}
    </>
  );
}
