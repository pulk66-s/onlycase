"use client";

import { useState, type CSSProperties } from "react";
import { tierOf, type Collection, type CraftCase, type Photo } from "./types";

export function CollectionView({ coll, onCraft, onView }: { coll: Collection; onCraft: (c: CraftCase) => void; onView: (p: Photo) => void }) {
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

      <section className="section craftbox">
        <h2>Craft a case</h2>
        <p className="note">Duplicates give shards ✦. Spend them to open one of this collection&apos;s cases for free.</p>
        {coll.craftCases.length === 0 && <p className="note">No case of this collection is available to craft right now.</p>}
        {coll.craftCases.map((c) => {
          const missing = c.cost - coll.shardBalance;
          return (
            <div key={c.slug} className="craftrow">
              <div className="craftname"><b>{c.name}</b><small>✦ {c.cost}</small></div>
              {missing > 0 && <small className="craftmiss">{missing} ✦ more</small>}
              <button className="btn btn-primary btn-sm" disabled={missing > 0} onClick={() => onCraft(c)}>Craft &amp; open</button>
            </div>
          );
        })}
      </section>

      <div className="grid">
        {photos.map((p) => {
          const owned = p.quantity > 0;
          const tier = tierOf(coll.tiers, p.rarity);
          return (
            <div key={p.id} className={`tile${owned ? "" : " locked"}${p.isBonus ? " bonus" : ""}`} style={{ "--c": tier.color } as CSSProperties}
              onClick={() => owned && onView(p)} role={owned ? "button" : undefined}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {owned && p.imageUrl && <img src={p.thumbUrl ?? p.imageUrl} alt={p.title} loading="lazy" decoding="async" />}
              <span className="rtag">{p.isBonus ? "Bonus" : tier.label}</span>
              {p.quantity > 1 && <span className="count">×{p.quantity}</span>}
              {p.removed && <span className="removed-tag" title="Taken down by a moderator">Removed</span>}
              {owned ? <span className="ttl">#{p.number} {p.title}</span> : (
                <div className="lock">
                  <span className="num">#{p.number}</span>
                  {p.isBonus && <small>Complete the series</small>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
