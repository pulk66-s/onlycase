"use client";

import { useT } from "@/i18n/provider";
import { CardZoom, type ZoomCard } from "./card-zoom";
import { useFlags } from "./flags";
import { Media } from "./media";
import { ReportDialog } from "./report";
import { useState, type CSSProperties } from "react";
import { tierOf, type Collection, type CraftCase } from "./types";

export function CollectionView({ coll, onCraft }: { coll: Collection; onCraft: (c: CraftCase) => void }) {
  const t = useT();
  const flags = useFlags();
  const [filter, setFilter] = useState<"all" | "missing" | "owned">("all");
  /** Full-size view: browses the owned photos shown in the grid, from `zoom`. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const photos = coll.photos.filter((p) => filter === "all" || (filter === "owned" ? p.quantity > 0 : p.quantity === 0));
  const viewable: ZoomCard[] = photos.flatMap((p) => p.quantity > 0 && p.imageUrl
    ? [{ key: p.id, imageUrl: p.imageUrl, kind: p.kind, title: p.title, number: p.number, tier: p.isBonus ? { label: t("Bonus"), color: tierOf(coll.tiers, p.rarity).color } : tierOf(coll.tiers, p.rarity), badge: t("Owned ×{n}", { n: p.quantity }) }]
    : []);
  const dupes = coll.photos.reduce((a, p) => a + Math.max(0, p.quantity - 1), 0);
  return (
    <>
      <section className="section">
        <div className="kv big"><b>{t("{owned} / {total} photos", { owned: coll.owned, total: coll.total })}</b><span className="shards">✦ {t("{n} shards", { n: coll.shardBalance })}</span></div>
        <div className="bar gold"><i style={{ width: `${(coll.owned / coll.total) * 100}%` }} /></div>
        <p className="note">
          {coll.completedAt ? t("Series complete — bonus photo unlocked 🎉") : t("{n} to go to unlock the bonus photo.", { n: coll.total - coll.owned })}
          {dupes > 0 && ` · ${dupes === 1 ? t("{n} duplicate", { n: dupes }) : t("{n} duplicates", { n: dupes })}`}
        </p>
        <div className="filters">
          {([["all", t("All")], ["owned", t("Owned")], ["missing", t("Missing")]] as const).map(([k, l]) => (
            <button key={k} className={`fchip${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </section>

      {flags.craft && <section className="section craftbox">
        <h2>{t("Craft a case")}</h2>
        <p className="note">{t("Duplicates give shards ✦. Spend them to open one of this collection's cases for free.")}</p>
        {coll.craftCases.length === 0 && <p className="note">{t("No case of this collection is available to craft right now.")}</p>}
        {coll.craftCases.map((c) => {
          const missing = c.cost - coll.shardBalance;
          return (
            <div key={c.slug} className="craftrow">
              <div className="craftname"><b>{c.name}</b><small>✦ {c.cost}</small></div>
              {missing > 0 && <small className="craftmiss">{t("{n} ✦ more", { n: missing })}</small>}
              <button className="btn btn-primary btn-sm" disabled={missing > 0} onClick={() => onCraft(c)}>{t("Craft & open")}</button>
            </div>
          );
        })}
      </section>}

      <div className="grid">
        {photos.map((p) => {
          const owned = p.quantity > 0;
          const tier = tierOf(coll.tiers, p.rarity);
          return (
            <div key={p.id} className={`tile${owned ? "" : " locked"}${p.isBonus ? " bonus" : ""}`} style={{ "--c": tier.color } as CSSProperties}
              onClick={() => { const i = viewable.findIndex((v) => v.key === p.id); if (i >= 0) setZoom(i); }} role={owned && p.imageUrl ? "button" : undefined}>
              {owned && p.imageUrl && <Media src={p.thumbUrl ?? p.imageUrl} kind={p.kind} alt={p.title} thumb />}
              <span className="rtag">{p.isBonus ? t("Bonus") : tier.label}</span>
              {p.quantity > 1 && <span className="count">×{p.quantity}</span>}
              {p.removed && <span className="removed-tag" title={t("Taken down by a moderator")}>{t("Removed")}</span>}
              {owned ? <span className="ttl">#{p.number} {p.title}</span> : (
                <div className="lock">
                  <span className="num">#{p.number}</span>
                  {p.isBonus && <small>{t("Complete the series")}</small>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {zoom !== null && viewable.length > 0 && <CardZoom cards={viewable} start={zoom} onClose={() => setZoom(null)} onReport={(c) => setReporting(c.key)} />}
      {reporting && <ReportDialog photoId={reporting} onClose={() => setReporting(null)} />}
    </>
  );
}
