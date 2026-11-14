"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useT } from "@/i18n/provider";
import type { BuyLimits } from "./case-buy";
import { CollectionView, coverBackground, Ring, scrollToTop, seriesGradient } from "./collection";
import { Pack } from "./pack";
import { SearchBar } from "./search-bar";
import { useFlags } from "./flags";
import { StreakPanel } from "./streaks";
import { PlanList } from "./subscriptions";
import { prefetchCase } from "./case-cache";
import { cachedDetail, cachedListing, loadDetail, loadListing, prefetchDetail, storeDetail } from "./collections-cache";
import { api, eur, type BuyCase, type Collection, type CraftCase, type CreatorPublic, type MarketCase, type MyCollection, type PlanOffer, type RecoCase, type RecoReason } from "./types";

/** Preview card of a drop: cover, price, rarities. */
function CaseCard({ c, onOpen, onCreator, badge }: { c: MarketCase; onOpen: (slug: string) => void; onCreator?: (handle: string) => void; badge?: string }) {
  const t = useT();
  return (
    <article className="mcase" onMouseEnter={() => prefetchCase(c.slug)} onFocus={() => prefetchCase(c.slug)} onTouchStart={() => prefetchCase(c.slug)}>
      <button className="mcase-cover" onClick={() => onOpen(c.slug)} aria-label={t("View {name}", { name: c.name })}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" /> : <Pack title={c.series.title} still />}
        <span className="mcase-price">{eur(c.priceCents)}</span>
        {badge && <span className="mcase-badge">{badge}</span>}
      </button>
      <div className="mcase-body">
        <h3>{c.name}</h3>
        <p className="note">
          {c.series.title} · {c.series.photoCount === 1 ? t("{n} photo", { n: c.series.photoCount }) : t("{n} photos", { n: c.series.photoCount })}
          {onCreator && <> · <button className="auth-link inline" onClick={() => onCreator(c.creator.handle)}>{c.creator.displayName}</button></>}
        </p>
        <div className="dots">
          {c.tiers.filter((t) => t.count > 0).map((t) => (
            <span key={t.label} className="rate" style={{ "--c": t.color } as CSSProperties} title={t.label}><i className="dot" />{t.count} {t.label}</span>
          ))}
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => onOpen(c.slug)}>{t("View · ×10 {price}", { price: eur(c.bundlePriceCents) })}</button>
      </div>
    </article>
  );
}

function useReasonLabel() {
  const t = useT();
  return (r: RecoReason) => {
    switch (r.kind) {
      case "continue": return t("Continue · {owned}/{total}", { owned: r.owned, total: r.total });
      case "creator": return t("Because you open {name}", { name: r.displayName });
      case "trending": return t("Trending this month");
      case "new": return t("New drop");
    }
  };
}

/** "For you" shelf: drops picked from the user's collections, creators and what others are opening. */
function Recommended({ items, onOpen, onCreator }: { items: RecoCase[]; onOpen: (slug: string) => void; onCreator: (handle: string) => void }) {
  const t = useT();
  const label = useReasonLabel();
  return (
    <section className="reco" aria-labelledby="reco-title">
      <div className="reco-head"><h2 id="reco-title">{t("Recommended for you")}</h2><span className="note">{t("Based on your collections and what is popular.")}</span></div>
      <div className="reco-row">
        {items.map((c) => <CaseCard key={c.slug} c={c} badge={label(c.reason)} onOpen={onOpen} onCreator={onCreator} />)}
      </div>
    </section>
  );
}

export function ExploreView({ creatorHandle, onOpenCase, onOpenCreator, onMessage, onBack, onSubscribe, subscribedPlans, toast }: {
  creatorHandle: string | null; onOpenCase: (slug: string) => void; onOpenCreator: (handle: string) => void; onMessage: (handle: string) => void; onBack: () => void;
  onSubscribe: (p: PlanOffer) => void; subscribedPlans: Set<string>; toast: (m: string) => void;
}) {
  const t = useT();
  const flags = useFlags();
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [creator, setCreator] = useState<CreatorPublic | null>(null);
  const [reco, setReco] = useState<RecoCase[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      if (creatorHandle) setCreator(await api<CreatorPublic>(`/api/creators/${creatorHandle}`));
      else {
        setCases((await api<{ cases: MarketCase[] }>("/api/cases")).cases);
        // The shelf is a bonus: a failure here must not break the page.
        api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => setReco([]));
      }
    } catch (e) { setError((e as Error).message); }
  }, [creatorHandle]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  if (creatorHandle) {
    return (
      <>
        <section className="section">
          <button className="auth-link" onClick={onBack}>{t("← All drops")}</button>
          {error && <p className="auth-msg error">{error}</p>}
          {creator && (
            <div className="profile-head">
              <div className="avatar">{creator.displayName.slice(0, 2).toUpperCase()}</div>
              <div>
                <h1>{creator.displayName} {creator.verified && <span className="status ok" title={t("Identity verified")}>{t("✓ verified")}</span>}</h1>
                <p className="note">@{creator.handle}</p>
                {creator.bio && <p className="sub">{creator.bio}</p>}
                <button className="btn btn-outline btn-sm" onClick={() => onMessage(creator.handle)}>{t("✉ Message")}</button>
              </div>
            </div>
          )}
        </section>
        {creator?.streak && flags.streaks && <StreakPanel handle={creator.handle} streak={creator.streak} toast={toast} onChanged={() => void load()} />}
        {creator && flags.purchases && <PlanList plans={creator.plans} mine={subscribedPlans} onSubscribe={onSubscribe} />}
        <div className="mcases">
          {creator?.cases.length === 0 && <p className="section note">{t("No drops on sale right now.")}</p>}
          {creator?.cases.map((c) => <CaseCard key={c.slug} c={c} onOpen={onOpenCase} />)}
        </div>
      </>
    );
  }

  return (
    <>
      <section className="section explore-hero">
        <div className="eyebrow">{t("Explore")}</div>
        <h1>{t("All drops")}</h1>
        <p className="sub">{t("Pick a creator, pick a drop, and open a case: you get a random photo from their collection.")}</p>
        <SearchBar onSelect={onOpenCreator} />
        {error && <p className="auth-msg error">{error}</p>}
      </section>
      {reco.length > 0 && <Recommended items={reco} onOpen={onOpenCase} onCreator={onOpenCreator} />}
      {reco.length > 0 && cases && cases.length > 0 && <h2 className="reco-all">{t("All drops")}</h2>}
      <div className="mcases">
        {cases === null && !error && <p className="section note">{t("Loading…")}</p>}
        {cases?.length === 0 && <p className="section note">{t("No drops on sale right now. Creators publish from the Studio tab.")}</p>}
        {cases?.map((c) => <CaseCard key={c.slug} c={c} onOpen={onOpenCase} onCreator={onOpenCreator} />)}
      </div>
    </>
  );
}

const DESKTOP = "(min-width: 1024px)";
/** Computer layout (side menu): the collections become a column next to the album instead of a page of their own. */
function useDesktop() {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(DESKTOP); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => window.matchMedia(DESKTOP).matches,
    () => false,
  );
}

const isComplete = (c: MyCollection) => c.completedAt !== null || (c.total > 0 && c.owned >= c.total);

/** Owned out of total per rarity, from most common to rarest. */
function RarityBar({ c }: { c: MyCollection }) {
  return (
    <span className="raritybar" aria-hidden="true">
      {c.tiers.filter((r) => r.total > 0).map((r) => (
        <span key={r.key} title={`${r.label} ${r.owned}/${r.total}`}><i style={{ width: `${(r.owned / r.total) * 100}%`, background: r.color }} /></span>
      ))}
    </span>
  );
}

/** A collection's cover on the Collection tab's first page. */
function SeriesCard({ c, onOpen }: { c: MyCollection; onOpen: () => void }) {
  const t = useT();
  const done = isComplete(c);
  return (
    <button className="scard" onClick={onOpen} onMouseEnter={() => prefetchDetail(c.slug)} onFocus={() => prefetchDetail(c.slug)} onTouchStart={() => prefetchDetail(c.slug)}
      aria-label={t("Open the {title} album", { title: c.title })}>
      <span className="scover" style={coverBackground(c.slug, c.coverUrl)}>
        {/* The photos obtained last, 2×2; empty cells get the plain placeholder gradient (not the cover and its text). */}
        {c.thumbUrls.length > 0 && (
          <span className="scover-fan" aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {[0, 1, 2, 3].map((i) => <span key={i} style={c.thumbUrls[i] ? undefined : { background: seriesGradient(c.slug) }}>{c.thumbUrls[i] && <img src={c.thumbUrls[i]} alt="" loading="lazy" decoding="async" />}</span>)}
          </span>
        )}
        {done &&<span className="scover-done">{t("Complete ✓")}</span>}
        <span className="scover-ring"><Ring owned={c.owned} total={c.total} size={30} stroke={4} done={done} />{c.owned}/{c.total}</span>
      </span>
      <span className="scard-t">{c.title}</span>
      <span className="scard-c">{c.creator.displayName}</span>
      <RarityBar c={c} />
      <span className="scard-meta">
        <span className="shardpill">✦ {c.shardBalance}</span>
        {c.duplicates > 0 && <span className="afact">{c.duplicates === 1 ? t("{n} duplicate", { n: c.duplicates }) : t("{n} duplicates", { n: c.duplicates })}</span>}
      </span>
    </button>
  );
}

/** A collection in the computer layout's column. */
function SeriesRow({ c, on, onOpen }: { c: MyCollection; on: boolean; onOpen: () => void }) {
  const t = useT();
  const done = isComplete(c);
  return (
    <button className={`dser${on ? " on" : ""}`} aria-current={on || undefined} onClick={onOpen} onMouseEnter={() => prefetchDetail(c.slug)} onFocus={() => prefetchDetail(c.slug)}>
      <span className="dser-th" style={coverBackground(c.slug, c.coverUrl)} />
      <span className="dser-txt">
        <span className="dser-t">{c.title}</span>
        <span className="dser-c">{c.creator.displayName} · {c.owned}/{c.total}{done && ` · ${t("Complete ✓")}`}</span>
        <span className="dser-bar"><i className={done ? "full" : ""} style={{ width: `${c.total ? (c.owned / c.total) * 100 : 0}%` }} /></span>
      </span>
    </button>
  );
}

/**
 * Collection tab, as a photo album. Phone: the covers of the member's collections, then the album of the one tapped
 * (straight to the album when there is only one). Computer: the collections in a column next to the album.
 * In both, collections in progress come first (most recently obtained first, as listed), complete ones at the bottom.
 */
export function CollectionsTab({ version, onCraft, onBuy, onOpenCase, onExplore, limits, buying }: {
  version: number;
  onCraft: (c: Collection, k: CraftCase) => void;
  /** Buys and opens cases of the collection shown (the app's purchase flow). */
  onBuy: (c: Collection, k: BuyCase, q: 1 | 10) => void | Promise<void>;
  onOpenCase: (slug: string) => void;
  onExplore: () => void;
  /** Self-exclusion and weekly limit left, to disable the buy buttons up front. */
  limits: BuyLimits | null;
  /** A purchase is starting: every buy button waits. */
  buying: boolean;
}) {
  const t = useT();
  const desktop = useDesktop();
  const rootRef = useRef<HTMLDivElement>(null);
  // Data already seen: shown immediately, then refreshed in the background.
  const [list, setList] = useState<MyCollection[] | null>(() => cachedListing()?.collections ?? null);
  /** The album the member opened; null on the covers page. */
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, Collection>>(() => { const f = cachedListing()?.first; return f ? { [f.series.slug]: f } : {}; });

  // List + details of the most recent one in a single request.
  useEffect(() => {
    let alive = true;
    loadListing().then((l) => {
      if (!alive) return;
      setList(l.collections);
      // The album stays open as long as its collection is still listed.
      setOpen((cur) => (cur && l.collections.some((c) => c.slug === cur) ? cur : null));
      const first = l.first;
      if (first) setDetails((d) => ({ ...d, [first.series.slug]: first }));
    }).catch(() => alive && setList((cur) => cur ?? []));
    return () => { alive = false; };
  }, [version]);

  const inProgress = list?.filter((c) => !isComplete(c)) ?? [];
  const done = list?.filter(isComplete) ?? [];
  const several = (list?.length ?? 0) > 1;
  /** The album shown: the one opened, otherwise (computer, or a single collection) the first of the list's order. */
  const shown = open ?? (list && (desktop || !several) ? (inProgress[0] ?? done[0])?.slug ?? null : null);
  // Computer: the album picked by default stays put (a purchase that completes it must not jump to another collection).
  if (desktop && open === null && shown) setOpen(shown);

  // Details of the album shown (after tapping its cover) and refresh after a purchase.
  useEffect(() => {
    if (!shown) return;
    let alive = true;
    loadDetail(shown).then((c) => alive && setDetails((d) => ({ ...d, [shown]: c }))).catch(() => {});
    return () => { alive = false; };
  }, [shown, version]);

  const go = (slug: string | null) => {
    if (slug) { const c = cachedDetail(slug); if (c) setDetails((d) => ({ ...d, [slug]: c })); }
    setOpen(slug);
    scrollToTop(rootRef.current);
  };
  /** A collection changed here (decraft): kept in the shared cache too, and the covers (shards, duplicates) refreshed. */
  const changed = (c: Collection) => {
    storeDetail(c);
    setDetails((d) => ({ ...d, [c.series.slug]: c }));
    loadListing().then((l) => setList(l.collections)).catch(() => {});
  };

  if (list === null) return <CollectionSkeleton />;
  if (list.length === 0) {
    return (
      <section className="section">
        <h2>{t("Your collection is empty")}</h2>
        <p className="sub">{t("Open your first case to get a photo.")}</p>
        <button className="btn btn-primary" onClick={onExplore}>{t("Explore drops")}</button>
      </section>
    );
  }

  if (!shown) {
    const owned = list.reduce((a, c) => a + c.owned, 0), total = list.reduce((a, c) => a + c.total, 0);
    return (
      <div className="chome" ref={rootRef}>
        <h1>{t("Collection")}</h1>
        <p className="sub">{t("{n} series · {owned} of {total} photos", { n: list.length, owned, total })}</p>
        {inProgress.length > 0 && <>
          <div className="shelf-h"><span>{t("In progress")}</span><span className="shelf-rule" /><span className="shelf-n">{inProgress.length}</span></div>
          <div className="covers">{inProgress.map((c) => <SeriesCard key={c.slug} c={c} onOpen={() => go(c.slug)} />)}</div>
        </>}
        {done.length > 0 && <>
          <div className="shelf-h"><span>{t("Complete")}</span><span className="shelf-rule" /><span className="shelf-n">{done.length}</span></div>
          <div className="covers">{done.map((c) => <SeriesCard key={c.slug} c={c} onOpen={() => go(c.slug)} />)}</div>
        </>}
      </div>
    );
  }

  const coll = details[shown] ?? null;
  const album = coll && coll.series.slug === shown
    ? <CollectionView key={shown} coll={coll} info={list.find((c) => c.slug === shown)} onBack={several && !desktop ? () => go(null) : undefined}
        onCraft={(k) => onCraft(coll, k)} onChange={changed} onBuy={(k, q) => onBuy(coll, k, q)}
        onOpenCase={onOpenCase} limits={limits} buying={buying} />
    : <CollectionSkeleton grid />;
  if (!desktop || !several) return <div ref={rootRef}>{album}</div>;
  return (
    <div className="coll-desk" ref={rootRef}>
      <nav className="dside" aria-label={t("Collection")}>
        {inProgress.length > 0 && <h4>{t("In progress")}</h4>}
        {inProgress.map((c) => <SeriesRow key={c.slug} c={c} on={c.slug === shown} onOpen={() => go(c.slug)} />)}
        {done.length > 0 && <h4>{t("Complete")}</h4>}
        {done.map((c) => <SeriesRow key={c.slug} c={c} on={c.slug === shown} onOpen={() => go(c.slug)} />)}
      </nav>
      <div className="coll-main">{album}</div>
    </div>
  );
}

function CollectionSkeleton({ grid = false }: { grid?: boolean }) {
  const t = useT();
  return (
    <div aria-busy="true" aria-label={t("Loading")}>
      {!grid && <section className="section"><div className="sk sk-line w40" /></section>}
      <section className="section"><div className="sk sk-line w30" /><div className="sk sk-line" /></section>
      <div className="grid">{Array.from({ length: 8 }, (_, i) => <div key={i} className="sk sk-tile" />)}</div>
    </div>
  );
}
