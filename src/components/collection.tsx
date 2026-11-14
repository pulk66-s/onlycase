"use client";

import { useLocale, useT } from "@/i18n/provider";
import { CaseBuyButtons, PurchaseConsent, type BuyLimits } from "./case-buy";
import { CardZoom, type ZoomCard } from "./card-zoom";
import { useFlags } from "./flags";
import { Media } from "./media";
import { ReportDialog } from "./report";
import { useEffect, useId, useState, type CSSProperties } from "react";
import { decraftCopies, tierOf, type BuyCase, type Collection, type CraftCase, type MyCollection, type Photo } from "./types";

/** Placeholder cover of a series without one: a gradient whose hues come from its slug (always the same for a series). */
export function seriesGradient(slug: string) {
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const a = h % 360, b = (a + 40 + ((h >>> 9) % 80)) % 360;
  return `linear-gradient(140deg, hsl(${a} 72% 56%), hsl(${b} 55% 32%))`;
}

/** Background of a series' cover: its image when the creator set one, the placeholder gradient otherwise. */
export const coverBackground = (slug: string, coverUrl: string | null | undefined): CSSProperties =>
  coverUrl ? { backgroundImage: `url("${coverUrl}")`, backgroundSize: "cover", backgroundPosition: "center" } : { background: seriesGradient(slug) };

/** Progress ring "owned / total" (green once the series is complete). */
export function Ring({ owned, total, size, stroke, done }: { owned: number; total: number; size: number; stroke: number; done: boolean }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, p = total ? Math.min(1, owned / total) : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="pring">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,.3)" strokeWidth={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={done ? "#4ade80" : "var(--gold)"} strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={`${c * p} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

/** Scrolls the page back to the top: the window on a phone, the content area on a computer. */
export function scrollToTop(from: Element | null) {
  window.scrollTo({ top: 0 });
  from?.closest(".scroll")?.scrollTo({ top: 0 });
}

/** Height of the app bar while it sticks to the top of the window (phones): the album's filters stick right below it. */
function useStickyTop() {
  const [top, setTop] = useState(0);
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>(".topbar");
    if (!bar) return;
    const update = () => setTop(getComputedStyle(bar).position === "sticky" ? bar.offsetHeight : 0);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(bar);
    window.addEventListener("resize", update);
    return () => { ro.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  return top;
}

type Filter = "all" | "owned" | "missing";

/**
 * The album of one collection: header (cover, progress ring, counts), one "Complete the collection" card (Buy with
 * money or Craft with shards), then the photos on one shelf per rarity, rarest first, the bonus photo last.
 */
export function CollectionView({ coll, info, onBack, onCraft, onChange, onBuy, onOpenCase, limits = null, buying = false }: {
  coll: Collection;
  /** The collection's line in "my collections" (creator, cover), when known. */
  info?: MyCollection;
  /** Back to the collections' covers (none when there is only one collection). */
  onBack?: () => void;
  onCraft: (c: CraftCase) => void;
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
  const flags = useFlags();
  const stickyTop = useStickyTop();
  const [filter, setFilter] = useState<Filter>("all");
  /** Full-size view: browses the owned photos shown in the album, from `zoom`. */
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

  const shown = (p: Photo) => filter === "all" || (filter === "owned" ? p.quantity > 0 : p.quantity === 0);
  /** Shelves from the rarest rarity to the most common, each with what the filter keeps. */
  const shelves = [...coll.tiers].reverse().map((tier, rank) => {
    const all = coll.photos.filter((p) => !p.isBonus && p.rarity === tier.key);
    // The two rarest rarities glow, like their cards elsewhere in the app.
    return { tier, all, top: rank < 2, owned: all.filter((p) => p.quantity > 0).length, photos: all.filter(shown) };
  }).filter((s) => s.photos.length > 0);
  const bonuses = coll.photos.filter((p) => p.isBonus);
  const shownBonuses = bonuses.filter(shown);
  /** Owned photos in the order the album shows them: the zoom browses them in that order. */
  const ordered = [...shelves.flatMap((s) => s.photos), ...shownBonuses];
  const viewable: ZoomCard[] = ordered.flatMap((p) => p.quantity > 0 && p.imageUrl
    ? [{ key: p.id, imageUrl: p.imageUrl, kind: p.kind, title: p.title, number: p.number, tier: p.isBonus ? { label: t("Bonus"), color: tierOf(coll.tiers, p.rarity).color } : tierOf(coll.tiers, p.rarity), badge: t("Owned ×{n}", { n: p.quantity }) }]
    : []);
  const openZoom = (p: Photo) => { const i = viewable.findIndex((v) => v.key === p.id); if (i >= 0) setZoom(i); };
  const dupes = spareIds.length;
  /** Photos still missing (bonus excluded). */
  const missing = coll.total - coll.owned;
  const done = missing === 0;
  const bonusColor = coll.tiers.at(-1)?.color ?? "#f5b301";

  return (
    <div className="album">
      {onBack && (
        <div className="album-nav">
          <button className="album-back" onClick={onBack}>‹ {t("Collection")}</button>
          <span className="shardpill">✦ {coll.shardBalance}</span>
        </div>
      )}
      <div className="album-top">
        <div className="album-head">
          <div className="ahero" style={coverBackground(coll.series.slug, info?.coverUrl)}>
            <div className="ahero-txt">
              {info && <div className="ahero-who">{info.creator.displayName}</div>}
              <h2>{coll.series.title}</h2>
            </div>
            <div className="ahero-ring">
              <Ring owned={coll.owned} total={coll.total} size={64} stroke={6} done={done} />
              <b>{done ? "✓" : `${coll.owned}/${coll.total}`}</b>
            </div>
          </div>
          <div className="afacts">
            {coll.completedAt
              ? <span className="afact ok">{t("Complete ✓ · bonus unlocked")}</span>
              : <span className="afact">{t("{owned} of {total} photos", { owned: coll.owned, total: coll.total })}</span>}
            {dupes > 0 && <span className="afact">{dupes === 1 ? t("{n} duplicate", { n: dupes }) : t("{n} duplicates", { n: dupes })}</span>}
            <span className="shardpill">✦ {t("{n} shards", { n: coll.shardBalance })}</span>
          </div>
          {decraftMsg && <p className="note" role="status">{decraftMsg}</p>}
        </div>
        <GetPhotos coll={coll} missing={missing} onBuy={onBuy} onCraft={onCraft} onOpenCase={onOpenCase} limits={limits} buying={buying}
          dupes={dupes} sparesValue={sparesValue} decrafting={decrafting} onDecraftAll={decraftAll} />
      </div>

      <div className="afilters" role="group" aria-label={t("Filter")} style={{ top: stickyTop }}>
        {([["all", t("All"), coll.total], ["owned", t("Owned"), coll.owned], ["missing", t("Missing"), missing]] as const).map(([k, l, n]) => (
          <button key={k} className={`fchip${filter === k ? " on" : ""}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l} <span className="fcount">{n}</span></button>
        ))}
      </div>

      {shelves.map(({ tier, all, top, owned, photos }) => (
        <section key={tier.key} className={`shelf${top ? " top" : ""}`} style={{ "--c": tier.color } as CSSProperties} aria-label={tier.label}>
          <div className="shelf-h"><i className="shelf-dot" /><span>{tier.label}</span><span className="shelf-rule" /><span className="shelf-n">{owned}/{all.length}</span></div>
          <div className="atiles">
            {photos.map((p) => <PhotoTile key={p.id} p={p} label={tier.label} onOpen={() => openZoom(p)} />)}
          </div>
        </section>
      ))}

      {shownBonuses.length > 0 && (
        <section className="shelf" style={{ "--c": bonusColor } as CSSProperties} aria-label={t("Bonus")}>
          <div className="shelf-h"><i className="shelf-dot" /><span>{t("Bonus")}</span><span className="shelf-rule" /><span className="shelf-n">{bonuses.filter((b) => b.quantity > 0).length}/{bonuses.length}</span></div>
          {shownBonuses.map((p) => (
            <div key={p.id} className="bonus-row">
              <PhotoTile p={p} label={t("Bonus")} bonus onOpen={() => openZoom(p)} />
              {p.quantity > 0
                ? <p><b>{t("Bonus photo unlocked.")}</b> {t("It is yours, outside the draw.")}</p>
                : <p><b>{p.title}</b><br />{t("Unlocks when the series is complete. It never comes out of a case.")}</p>}
            </div>
          ))}
        </section>
      )}

      {zoom !== null && viewable.length > 0 && <CardZoom cards={viewable} start={zoom} onClose={() => setZoom(null)} onReport={(c) => setReporting(c.key)}
        actions={(c) => {
          const p = coll.photos.find((x) => x.id === c.key);
          if (!flags.decraft || !p || p.isBonus || p.quantity < 2) return null;
          return <button className="btn btn-shard czoom-wide" disabled={decrafting} onClick={() => void decraft([p.id])}>{t("Turn a copy into shards (+{n} ✦)", { n: decraftValue(p) })}</button>;
        }} />}
      {reporting && <ReportDialog target={{ photoId: reporting }} onClose={() => setReporting(null)} />}
    </div>
  );
}

/** One photo of the album: owned (thumbnail, opens the zoom) or missing (its number on a striped placeholder). */
function PhotoTile({ p, label, bonus = false, onOpen }: { p: Photo; label: string; bonus?: boolean; onOpen: () => void }) {
  const t = useT();
  const owned = p.quantity > 0;
  const cls = `atile${owned ? " own" : " miss"}${bonus ? " bonus" : ""}`;
  if (!owned) {
    return (
      <div className={cls} role="img" aria-label={t("#{n}, missing", { n: p.number })}>
        <span className="atile-num"><b>{bonus ? `#${p.number}` : p.number}</b><small>{label}</small></span>
      </div>
    );
  }
  const body = (
    <>
      {p.imageUrl && <Media src={p.thumbUrl ?? p.imageUrl} kind={p.kind} alt={p.title} thumb />}
      {p.quantity > 1 && <span className="atile-cnt">×{p.quantity}</span>}
      {p.removed && <span className="removed-tag" title={t("Taken down by a moderator")}>{t("Removed")}</span>}
      <span className="atile-cap">#{p.number} {p.title}</span>
    </>
  );
  return p.imageUrl
    ? <button className={cls} onClick={onOpen} aria-label={`#${p.number} ${p.title}, ${label}${p.quantity > 1 ? ` ×${p.quantity}` : ""}`}>{body}</button>
    : <div className={cls}>{body}</div>;
}

/** Chips to pick one of the collection's cases (only when it has several). */
function CaseChips<K extends { slug: string; name: string }>({ cases, current, onPick }: { cases: K[]; current: string; onPick: (slug: string) => void }) {
  const t = useT();
  if (cases.length < 2) return null;
  return (
    <div className="get-cases" role="group" aria-label={t("Choose a case")}>
      {cases.map((k) => <button key={k.slug} className={`fchip${k.slug === current ? " on" : ""}`} aria-pressed={k.slug === current} onClick={() => onPick(k.slug)}>{k.name}</button>)}
    </div>
  );
}

/**
 * The single "Complete the collection" card (titled like the block it replaces, PR #19): Buy (the app's purchase flow, ×1 / ×10, odds, consent, limits) or Craft (with shards,
 * plus turning every duplicate into shards). Folded once the series is complete, where nothing is left to buy.
 */
function GetPhotos({ coll, missing, onBuy, onCraft, onOpenCase, limits, buying, dupes, sparesValue, decrafting, onDecraftAll }: {
  coll: Collection; missing: number;
  onBuy?: (k: BuyCase, q: 1 | 10) => void | Promise<void>; onCraft: (c: CraftCase) => void; onOpenCase?: (slug: string) => void;
  limits: BuyLimits | null; buying: boolean;
  dupes: number; sparesValue: number; decrafting: boolean; onDecraftAll: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const flags = useFlags();
  const [tab, setTab] = useState<"buy" | "craft">("buy");
  const ids = useId();
  const [caseSlug, setCaseSlug] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const canBuy = flags.purchases && !!onBuy && coll.buyCases.length > 0 && missing > 0;
  const canCraft = flags.craft || (flags.decraft && sparesValue > 0);
  const active = canBuy && (tab === "buy" || !canCraft) ? "buy" : canCraft ? "craft" : null;
  if (!active) return null;

  if (missing === 0 && !unfolded) {
    return (
      <div className="get">
        <div className="get-done">
          <span><b>{t("Series complete.")}</b> {t("Further openings would only give duplicates, so shards.")}</span>
          <button className="auth-link inline" onClick={() => setUnfolded(true)}>{t("Craft / duplicates")}</button>
        </div>
      </div>
    );
  }

  const remaining = limits?.remainingCents ?? Infinity;
  const excludedUntil = limits?.selfExcludedUntil ?? null;
  const cheapest = Math.min(...coll.buyCases.map((k) => k.priceCents));
  const buyCase = coll.buyCases.find((k) => k.slug === caseSlug) ?? coll.buyCases[0];
  const craftCase = coll.craftCases.find((k) => k.slug === caseSlug) ?? coll.craftCases[0];
  const single = (active === "buy" ? coll.buyCases : coll.craftCases).length === 1 ? (active === "buy" ? buyCase : craftCase) : null;

  return (
    <div className="get">
      <div className="get-h"><b>{t("Complete the collection")}</b>{single && <span className="get-case">{single.name}</span>}</div>
      {canBuy && canCraft && (
        <div className="get-seg" role="tablist">
          <button role="tab" id={`${ids}-buy-tab`} aria-controls={`${ids}-buy`} aria-selected={active === "buy"} onClick={() => setTab("buy")}><span className="get-cur">€</span>{t("Buy")}</button>
          <button role="tab" id={`${ids}-craft-tab`} aria-controls={`${ids}-craft`} aria-selected={active === "craft"} onClick={() => setTab("craft")}><span className="get-sh">✦</span>{t("Craft")}</button>
        </div>
      )}

      {active === "buy" && onBuy && buyCase && (
        <div className="get-body" id={`${ids}-buy`} role={canCraft ? "tabpanel" : undefined} aria-labelledby={canCraft ? `${ids}-buy-tab` : undefined}>
          <CaseChips cases={coll.buyCases} current={buyCase.slug} onPick={setCaseSlug} />
          <div className="get-row">
            <b>{buyCase.name}</b>
            {onOpenCase && <button className="auth-link inline" onClick={() => onOpenCase(buyCase.slug)}>{t("See the odds")}</button>}
          </div>
          {excludedUntil && <p className="warn">{t("You are self-excluded until {date}.", { date: new Date(excludedUntil).toLocaleDateString(locale) })}</p>}
          {!excludedUntil && remaining < cheapest && <p className="warn">{t("Weekly spending limit reached.")}</p>}
          <CaseBuyButtons key={buyCase.slug} name={buyCase.name} priceCents={buyCase.priceCents} bundlePriceCents={buyCase.bundlePriceCents} onBuy={(q) => onBuy(buyCase, q)}
            disabled={(q) => buying || !!excludedUntil || (q === 10 ? buyCase.bundlePriceCents : buyCase.priceCents) > remaining} />
          <p className="get-hint"><span className="get-i" aria-hidden="true">i</span><span>{t("Each opening is a random draw: you cannot choose a photo, but within the drawn rarity, missing photos come first.")}</span></p>
          <PurchaseConsent />
        </div>
      )}

      {active === "craft" && (
        <div className="get-body" id={`${ids}-craft`} role={canBuy ? "tabpanel" : undefined} aria-labelledby={canBuy ? `${ids}-craft-tab` : undefined}>
          {flags.craft && (coll.craftCases.length === 0 || !craftCase
            ? <p className="note">{t("No case of this collection is available to craft right now.")}</p>
            : <>
              <CaseChips cases={coll.craftCases} current={craftCase.slug} onPick={setCaseSlug} />
              <div className="get-row"><span>{craftCase.name}</span><b className="shards">✦ {coll.shardBalance} / {craftCase.cost}</b></div>
              <div className="get-meter"><i style={{ width: `${Math.min(100, (coll.shardBalance / Math.max(1, craftCase.cost)) * 100)}%` }} /></div>
              <button className="btn btn-shard" disabled={coll.shardBalance < craftCase.cost} onClick={() => onCraft(craftCase)}>
                {coll.shardBalance < craftCase.cost ? t("Missing {n} ✦", { n: craftCase.cost - coll.shardBalance }) : t("Craft & open")}
              </button>
              <p className="note get-fine">{t("A crafted case opens for free. Same random draw as a purchase.")}</p>
            </>)}
          {flags.decraft && (
            <div className="get-decraft">
              {sparesValue > 0
                ? <><span>{dupes === 1 ? t("{n} duplicate", { n: dupes }) : t("{n} duplicates", { n: dupes })} · <b className="shards">+{sparesValue} ✦</b></span>
                  <button className="get-turn" disabled={decrafting} onClick={onDecraftAll}>{t("Turn all into shards")}</button></>
                : <span>{t("No duplicate to turn into shards.")}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
