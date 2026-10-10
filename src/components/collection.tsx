"use client";

import { useState, type CSSProperties } from "react";
import { color, RARITY_LABEL, type Collection, type Photo } from "./types";

export function CollectionView({ coll, onCraft, onView }: { coll: Collection; onCraft: (p: Photo) => void; onView: (p: Photo) => void }) {
  const [filter, setFilter] = useState<"all" | "missing" | "owned">("all");
  const photos = coll.photos.filter((p) => filter === "all" || (filter === "owned" ? p.quantity > 0 : p.quantity === 0));
  const dupes = coll.photos.reduce((a, p) => a + Math.max(0, p.quantity - 1), 0);
  return (
    <>
      <section className="section">
        <div className="kv big"><b>{coll.owned} / {coll.total} photos</b><span className="shards">✦ {coll.shardBalance} éclats</span></div>
        <div className="bar gold"><i style={{ width: `${(coll.owned / coll.total) * 100}%` }} /></div>
        <p className="note">
          {coll.completedAt ? "Série complète — photo bonus débloquée 🎉" : `Encore ${coll.total - coll.owned} pour débloquer la photo bonus.`}
          {dupes > 0 && ` · ${dupes} doublon${dupes > 1 ? "s" : ""}`}
        </p>
        <div className="filters">
          {([["all", "Toutes"], ["owned", "Obtenues"], ["missing", "Manquantes"]] as const).map(([k, l]) => (
            <button key={k} className={`fchip${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </section>
      <div className="grid">
        {photos.map((p) => {
          const owned = p.quantity > 0;
          const missingShards = p.craftCost != null ? p.craftCost - coll.shardBalance : 0;
          return (
            <div key={p.id} className={`tile r-${p.rarity}${owned ? "" : " locked"}${p.isBonus ? " bonus" : ""}`} style={{ "--c": color(p.rarity) } as CSSProperties}
              onClick={() => owned && onView(p)} role={owned ? "button" : undefined}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {owned && p.imageUrl && <img src={p.imageUrl} alt={p.title} />}
              <span className="rtag">{p.isBonus ? "Bonus" : RARITY_LABEL[p.rarity]}</span>
              {p.quantity > 1 && <span className="count">×{p.quantity}</span>}
              {owned ? <span className="ttl">#{p.number} {p.title}</span> : (
                <div className="lock">
                  <span className="num">#{p.number}</span>
                  {p.craftCost != null ? (
                    <>
                      <button className="craft" disabled={missingShards > 0} onClick={(e) => { e.stopPropagation(); onCraft(p); }}>Fabriquer · ✦ {p.craftCost}</button>
                      {missingShards > 0 && <small>encore {missingShards} ✦</small>}
                    </>
                  ) : <small>Complète la série</small>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
