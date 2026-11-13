"use client";

import { useLocale, useT } from "@/i18n/provider";
import { CaseBuyButtons, PurchaseConsent, type BuyLimits } from "./case-buy";
import { CardZoom, type ZoomCard } from "./card-zoom";
import { useFlags } from "./flags";
import { Media } from "./media";
import { ReportDialog } from "./report";
import { useState, type CSSProperties } from "react";
import { decraftCopies, tierOf, type BuyCase, type Collection, type CraftCase, type Photo } from "./types";

export function CollectionView({ coll, onCraft, onChange, onBuy, onOpenCase, limits = null, buying = false }: {
  coll: Collection; onCraft: (c: CraftCase) => void;
  /** The collection after a decraft (fewer copies, more shards). */
  onChange: (c: Collection) => void;
  /** Buys and opens cases of this collection (the app's purchase flow); without it, nothing is offered for sale here. */
  onBuy?: (k: BuyCase, q: 1 | 10) => void | Promise<void>;
  /** Opens a case's page (its odds). */
  onOpenCase?: (slug: string) => void;
  /** The viewer's self-exclusion and what is left of their weekly limit (null while unknown: the server still checks). */
  limits?: BuyLimits | null;
  /** A purchase is starting somewhere in the app: every buy button waits. */
  buying?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const flags = useFlags();
  const [filter, setFilter] = useState<"all" | "missing" | "owned">("all");
  /** Full-size view: browses the owned photos shown in the grid, from `zoom`. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const [decrafting, setDecrafting] = useState(false);
  const [decraftMsg, setDecraftMsg] = useState<string | null>(null);
  /** Shards a spare copy of `p` gives when decrafted. */
  const decraftValue = (p: Photo) => coll.tiers.find((x) => x.key === p.rarity)?.shards ?? 0;
  const spares = coll.photos.filter((p) => !p.isBonus && p.quantity > 1);
  const sparesValue = spares.reduce((a, p) => a + (p.quantity - 1) * decraftValue(p), 0);
  /** Every spare copy, one entry each. */
  const spareIds = spares.flatMap((p) => Array<string>(p.quantity - 1).fill(p.id));
  /** Turns spare copies into shards: one copy per entry of `photoIds`. */
  async function decraft(photoIds: string[]) {
    setDecrafting(true);
    try {
      const r = await decraftCopies(photoIds);
      onChange({
        ...coll,
        shardBalance: r.balances[coll.series.id] ?? coll.shardBalance,
        photos: coll.photos.map((p) => (p.id in r.quantities ? { ...p, quantity: r.quantities[p.id] } : p)),
      });
      setDecraftMsg(t("+{n} ✦ shards", { n: r.gained }));
    } catch (e) {
      setDecraftMsg((e as Error).message);
    } finally {
      setDecrafting(false);
    }
  }
  const decraftAll = () => {
    if (window.confirm(t("Turn your {n} duplicates into {shards} ✦ shards? You keep one copy of each photo.", { n: spareIds.length, shards: sparesValue }))) {
      void decraft(spareIds);
    }
  };
  const photos = coll.photos.filter((p) => filter === "all" || (filter === "owned" ? p.quantity > 0 : p.quantity === 0));
  const viewable: ZoomCard[] = photos.flatMap((p) => p.quantity > 0 && p.imageUrl
    ? [{ key: p.id, imageUrl: p.imageUrl, kind: p.kind, title: p.title, number: p.number, tier: p.isBonus ? { label: t("Bonus"), color: tierOf(coll.tiers, p.rarity).color } : tierOf(coll.tiers, p.rarity), badge: t("Owned ×{n}", { n: p.quantity }) }]
    : []);
  const dupes = coll.photos.reduce((a, p) => a + Math.max(0, p.quantity - 1), 0);
  /** Photos still missing (bonus excluded): nothing to buy once there are none. */
  const missing = coll.total - coll.owned;
  const remaining = limits?.remainingCents ?? Infinity;
  const excludedUntil = limits?.selfExcludedUntil ?? null;
  const cheapest = Math.min(...coll.buyCases.map((k) => k.priceCents));
  return (
    <>
      <section className="section">
        <div className="kv big"><b>{t("{owned} / {total} photos", { owned: coll.owned, total: coll.total })}</b><span className="shards">✦ {t("{n} shards", { n: coll.shardBalance })}</span></div>
        <div className="bar gold"><i style={{ width: `${(coll.owned / coll.total) * 100}%` }} /></div>
        <p className="note">
          {coll.completedAt ? t("Series complete — bonus photo unlocked 🎉") : t("{n} to go to unlock the bonus photo.", { n: coll.total - coll.owned })}
          {dupes > 0 && ` · ${dupes === 1 ? t("{n} duplicate", { n: dupes }) : t("{n} duplicates", { n: dupes })}`}
        </p>
        {flags.decraft && sparesValue > 0 && (
          <div className="decraftbar">
            <button className="btn btn-outline btn-sm" disabled={decrafting} onClick={decraftAll}>{t("Turn duplicates into shards (+{n} ✦)", { n: sparesValue })}</button>
          </div>
        )}
        {decraftMsg && <p className="note" role="status">{decraftMsg}</p>}
        <div className="filters">
          {([["all", t("All")], ["owned", t("Owned")], ["missing", t("Missing")]] as const).map(([k, l]) => (
            <button key={k} className={`fchip${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </section>

      {flags.purchases && onBuy && coll.buyCases.length > 0 && missing > 0 && <section className="section buybox">
        <h2>{t("Complete the collection")}</h2>
        <p className="note">
          <b>{missing === 1 ? t("{n} missing photo", { n: missing }) : t("{n} missing photos", { n: missing })}</b>
          {" · "}{t("Each opening is a random draw: you cannot choose a photo, but within the drawn rarity, missing photos come first.")}
        </p>
        {excludedUntil && <p className="warn">{t("You are self-excluded until {date}.", { date: new Date(excludedUntil).toLocaleDateString(locale) })}</p>}
        {!excludedUntil && remaining < cheapest && <p className="warn">{t("Weekly spending limit reached.")}</p>}
        {coll.buyCases.map((k) => (
          <div key={k.slug} className="craftrow buyrow">
            <div className="craftname">
              <b>{k.name}</b>
              {onOpenCase && <button className="auth-link inline" onClick={() => onOpenCase(k.slug)}>{t("See the odds")}</button>}
            </div>
            <CaseBuyButtons name={k.name} priceCents={k.priceCents} bundlePriceCents={k.bundlePriceCents} onBuy={(q) => onBuy(k, q)}
              disabled={(q) => buying || !!excludedUntil || (q === 10 ? k.bundlePriceCents : k.priceCents) > remaining} />
          </div>
        ))}
        <PurchaseConsent />
      </section>}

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
      {zoom !== null && viewable.length > 0 && <CardZoom cards={viewable} start={zoom} onClose={() => setZoom(null)} onReport={(c) => setReporting(c.key)}
        actions={(c) => {
          const p = coll.photos.find((x) => x.id === c.key);
          if (!flags.decraft || !p || p.isBonus || p.quantity < 2) return null;
          return <button className="btn btn-ghost btn-sm" disabled={decrafting} onClick={() => void decraft([p.id])}>{t("Turn a copy into shards (+{n} ✦)", { n: decraftValue(p) })}</button>;
        }} />}
      {reporting && <ReportDialog target={{ photoId: reporting }} onClose={() => setReporting(null)} />}
    </>
  );
}
