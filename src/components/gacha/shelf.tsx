"use client";

import { useEffect, useState } from "react";
import { api, tierOf, type CaseData, type Collection, type CraftCase, type MyCollection, type Photo, type TierRef } from "../types";
import { frameNo, Media } from "../lab/shared";
import { hrefOf } from "./route";

/** The collection as an acrylic display case, one per series: every figure on its stand, the missing ones as empty stands. */
export function Shelf({ slug, version, onCraft }: { slug: string | null; version: number; onCraft: (k: CraftCase, c: Collection) => void }) {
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

  if (!list) return <p className="g-wait">ちょっと待って</p>;
  if (!list.length) {
    return (
      <section className="shelf-empty">
        <h1 className="g-title">Vitrine vide</h1>
        <a className="g-btn red" href={hrefOf({ v: "aisle" })}>Aller à l&apos;allée</a>
      </section>
    );
  }
  const active = slug ?? list[0].slug;

  return (
    <section className="shelf-page">
      <header className="g-head">
        <h1 className="g-title"><span lang="ja">陳列棚</span>Vitrine</h1>
        <p className="g-sub">{list.length} {list.length > 1 ? "séries" : "série"} en exposition</p>
      </header>
      <nav className="tags" aria-label="Séries">
        {list.map((c) => (
          <a key={c.slug} className="tag" href={hrefOf({ v: "shelf", slug: c.slug })} aria-current={c.slug === active ? "page" : undefined}>
            <b>{c.title}</b>
            <span>{c.owned}/{c.total}</span>
          </a>
        ))}
      </nav>

      {col && (
        <>
          <div className="case-head">
            <h2>{col.series.title}</h2>
            {col.completedAt && <span className="comp-sticker">コンプ済</span>}
            <span className="case-count">{col.owned}<small>/{col.total}</small></span>
          </div>
          <Showcase photos={col.photos} tiers={col.tiers} />
          {col.craftCases.length > 0 && (
            <div className="exchange">
              <p className="exchange-sign"><span lang="ja">メダル交換所</span>Échange de médailles</p>
              <div className="cup" aria-label={`${col.shardBalance} médailles`}><Medals n={col.shardBalance} /><b>{col.shardBalance}</b></div>
              <div className="exchange-list">
                {col.craftCases.map((k) => (
                  <button key={k.slug} className="g-btn" disabled={col.shardBalance < k.cost} onClick={() => onCraft(k, col)}>
                    {k.name}<small>{k.cost} médailles{col.shardBalance < k.cost ? `, manque ${k.cost - col.shardBalance}` : ""}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** A little stack of medals, one coin per 10 (capped), for the token cup. */
export function Medals({ n }: { n: number }) {
  return (
    <span className="medals" aria-hidden="true">
      {Array.from({ length: Math.min(8, Math.max(1, Math.ceil(n / 10))) }, (_, i) => <i key={i} style={{ "--i": i } as React.CSSProperties} />)}
    </span>
  );
}

/** Rows of acrylic stands. Owned figures can be taken out (lightbox); missing ones show their number and, on a machine page, the blurred teaser. */
export function Showcase({ photos, tiers, previews = [] }: { photos: Photo[]; tiers: TierRef[]; previews?: CaseData["previews"] }) {
  const [look, setLook] = useState<Photo | null>(null);
  const teaser = new Map(previews.map((p) => [p.id, p.previewUrl]));

  useEffect(() => {
    if (!look) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLook(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [look]);

  return (
    <>
      <div className="showcase">
        {photos.map((p) => {
          const src = !p.removed && p.quantity > 0 ? p.thumbUrl ?? p.imageUrl : null;
          const t = tierOf(tiers, p.rarity);
          const blur = !src ? teaser.get(p.id) : undefined;
          return (
            <div key={p.id} className={`stand${src ? " is-owned" : ""}${p.isBonus ? " is-bonus" : ""}`} style={{ "--tc": t.color } as React.CSSProperties}>
              {src ? (
                <button className="fig" onClick={() => setLook(p)} aria-label={`Voir ${p.title}`}>
                  <Media src={src} kind={p.thumbUrl ? "image" : p.kind} alt="" />
                </button>
              ) : (
                <div className="fig fig-missing">
                  {blur ? <Media src={blur} kind="image" alt="" className="teaser" /> : null}
                  <span>?</span>
                </div>
              )}
              <div className="stand-base">
                <span>No.{frameNo(p.number)}</span>
                <i title={t.label} />
              </div>
              {p.quantity > 1 && <span className="dup-sticker">×{p.quantity}</span>}
              {p.isBonus && <span className="bonus-sticker">シークレット</span>}
            </div>
          );
        })}
      </div>

      {look && look.imageUrl && (
        <div className="g-lightbox" role="dialog" aria-modal="true" aria-label={look.title} onClick={() => setLook(null)}>
          <figure>
            <Media src={look.imageUrl} kind={look.kind} alt={look.title} />
            <figcaption>No.{frameNo(look.number)} {look.title}{look.quantity > 1 ? ` ×${look.quantity}` : ""}</figcaption>
          </figure>
        </div>
      )}
    </>
  );
}
