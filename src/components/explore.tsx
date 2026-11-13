"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { useT } from "@/i18n/provider";
import type { BuyLimits } from "./case-buy";
import { CollectionView } from "./collection";
import { Pack } from "./pack";
import { SearchBar } from "./search-bar";
import { useFlags } from "./flags";
import { StreakPanel } from "./streaks";
import { PlanList } from "./subscriptions";
import { prefetchCase } from "./case-cache";
import { cachedDetail, cachedListing, loadDetail, loadListing, prefetchDetail } from "./collections-cache";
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

/** Collection tab: pick a collection (one per creator/series), then the photo grid. */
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
  // Data already seen: shown immediately, then refreshed in the background.
  const [list, setList] = useState<MyCollection[] | null>(() => cachedListing()?.collections ?? null);
  const [slug, setSlug] = useState<string | null>(() => cachedListing()?.collections[0]?.slug ?? null);
  const [coll, setColl] = useState<Collection | null>(() => { const l = cachedListing(); return l?.first ?? null; });

  // List + details of the most recent one in a single request.
  useEffect(() => {
    let alive = true;
    loadListing().then((l) => {
      if (!alive) return;
      setList(l.collections);
      setSlug((cur) => (cur && l.collections.some((c) => c.slug === cur) ? cur : l.collections[0]?.slug ?? null));
      if (l.first) setColl((cur) => (cur && cur.series.slug !== l.first!.series.slug ? cur : l.first));
    }).catch(() => alive && setList((cur) => cur ?? []));
    return () => { alive = false; };
  }, [version]);

  // Details of another collection (after clicking its chip) and refresh after a purchase.
  useEffect(() => {
    if (!slug) return;
    let alive = true;
    loadDetail(slug).then((c) => alive && setColl(c)).catch(() => {});
    return () => { alive = false; };
  }, [slug, version]);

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
  return (
    <>
      <section className="section">
        <div className="filters">
          {list.map((c) => (
            <button key={c.slug} className={`fchip${slug === c.slug ? " on" : ""}`}
              onMouseEnter={() => prefetchDetail(c.slug)} onFocus={() => prefetchDetail(c.slug)}
              onClick={() => { setSlug(c.slug); setColl(cachedDetail(c.slug)); }}>
              {c.title} · {c.creator.displayName} <small>{c.owned}/{c.total}</small>
            </button>
          ))}
        </div>
      </section>
      {coll && coll.series.slug === slug
        ? <CollectionView coll={coll} onCraft={(k) => onCraft(coll, k)} onChange={setColl} onBuy={(k, q) => onBuy(coll, k, q)} onOpenCase={onOpenCase} limits={limits} buying={buying} />
        : <CollectionSkeleton grid />}
    </>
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
