"use client";

import { useState, type CSSProperties } from "react";
import { tierOf, type Collection, type Photo } from "./types";

export function CollectionView({ coll, onCraft, onView }: { coll: Collection; onCraft: (p: Photo) => void; onView: (p: Photo) => void }) {
  const [filter, setFilter] = useState<"all" | "missing" | "owned">("all");
  const photos = coll.photos.filter((p) => filter === "all" || (filter === "owned" ? p.quantity > 0 : p.quantity === 0));
  const dupes = coll.photos.reduce((a, p) => a + Math.max(0, p.quantity - 1), 0);
  return (
    <>
      <section className="section">
        <div className="kv big"><b>{coll.owned} / {coll.total} photos</b><span className="shards">✦ {coll.shardBalance} shards</span></div>
        <div className="bar gold"><i style={{ width: `${(coll.owned / coll.total) * 100}%` }} /></div>
        <p className="note">
          {coll.completedAt ? "Series complete — bonus photo unlocked 🎉" : `${coll.total - coll.owned} to go to unlock the bonus photo.`}
          {dupes > 0 && ` · ${dupes} ${dupes === 1 ? "duplicate" : "duplicates"}`}
        </p>
        <div className="filters">
          {([["all", "All"], ["owned", "Owned"], ["missing", "Missing"]] as const).map(([k, l]) => (
            <button key={k} className={`fchip${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </section>
      <div className="grid">
        {photos.map((p) => {
          const owned = p.quantity > 0;
          const tier = tierOf(coll.tiers, p.rarity);
          const missingShards = p.craftCost != null ? p.craftCost - coll.shardBalance : 0;
          return (
            <div key={p.id} className={`tile${owned ? "" : " locked"}${p.isBonus ? " bonus" : ""}`} style={{ "--c": tier.color } as CSSProperties}
              onClick={() => owned && onView(p)} role={owned ? "button" : undefined}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {owned && p.imageUrl && <img src={p.thumbUrl ?? p.imageUrl} alt={p.title} loading="lazy" decoding="async" />}
              <span className="rtag">{p.isBonus ? "Bonus" : tier.label}</span>
              {p.quantity > 1 && <span className="count">×{p.quantity}</span>}
              {owned ? <span className="ttl">#{p.number} {p.title}</span> : (
                <div className="lock">
                  <span className="num">#{p.number}</span>
                  {p.craftCost != null ? (
                    <>
                      <button className="craft" disabled={missingShards > 0} onClick={(e) => { e.stopPropagation(); onCraft(p); }}>Craft · ✦ {p.craftCost}</button>
                      {missingShards > 0 && <small>{missingShards} ✦ more</small>}
                    </>
                  ) : <small>Complete the series</small>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
