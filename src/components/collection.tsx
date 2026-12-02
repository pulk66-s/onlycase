"use client";

import Link from "next/link";
import { useLocale, useT } from "@/i18n/provider";
import { CaseBuyButtons, CaseRates, PurchaseConsent, type BuyLimits } from "./case-buy";
import { CardZoom, type ZoomCard } from "./card-zoom";
import { cachedDetail, cachedListing, loadDetail, loadListing, prefetchDetail, storeDetail } from "./collections-cache";
import { useFlags } from "./flags";
import { collectionOffer } from "@/lib/collection-offer";
import { MARK } from "./marks";
import { Media } from "./media";
import { ReportDialog } from "./report";
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { decraftCopies, eur, tierOf, type BuyCase, type Collection, type CraftCase, type DecraftResult, type MyCollection, type Photo } from "./types";
import { spareRegular } from "@/lib/draw/foil";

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

/** Scrolls the page back to the top: the window on a phone, the content area on a computer. */
function scrollToTop(from: Element | null) {
  window.scrollTo({ top: 0 });
  from?.closest(".scroll")?.scrollTo({ top: 0 });
}

/** Height of the app bar while it sticks to the top of the window (phones): the series bar sticks right below it. */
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

const DESKTOP = "(min-width: 1024px)";
/** Computer layout (side menu shown): the list of collections goes into the menu only there. */
export function useDesktop() {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(DESKTOP); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => window.matchMedia(DESKTOP).matches,
    () => false,
  );
}

/**
 * Photo URLs can be signed and short-lived (flag `privateMedia`: valid 1 to 2 hours). A page left open refetches the collection
 * every half hour, and when the member comes back to the tab after that long, so its images never point to an expired link.
 * Within the hour the URLs are the same, so the refresh downloads no image again.
 */
const MEDIA_REFRESH_MS = 30 * 60_000;
function useMediaRefresh() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let last = Date.now();
    const bump = () => { last = Date.now(); setTick((n) => n + 1); };
    const timer = setInterval(bump, MEDIA_REFRESH_MS);
    const onShow = () => { if (document.visibilityState === "visible" && Date.now() - last >= MEDIA_REFRESH_MS) bump(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onShow); };
  }, []);
  return tick;
}

const isComplete = (c: MyCollection) => c.completedAt !== null || (c.total > 0 && c.owned >= c.total);
/** Lower case, without accents: what the series search compares. */
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** How a purchase from the collection was confirmed (phone: the confirmation step, which also holds the waiver box). */
export type BuyHow = { confirmed?: boolean; waiver?: boolean };
type BuyFn = (k: BuyCase, q: 1 | 10, how?: BuyHow) => void | Promise<void>;

/**
 * Collection tab. Computer: the member's collections are listed in the app's side menu, under « Collection » (`railSlot`),
 * next to the album of the one picked. Phone: the album, whose title opens the list of collections in a sheet.
 * In both, collections in progress come first (most recently obtained first, as listed), complete ones at the bottom.
 */
export function CollectionsTab({ version, onCraft, onBuy, onOpenCase, onExplore, limits, buying, waiverNeeded, railSlot, footer }: {
  version: number;
  onCraft: (c: Collection, k: CraftCase) => void;
  /** Buys and opens cases of the collection shown (the app's purchase flow). */
  onBuy: (c: Collection, k: BuyCase, q: 1 | 10, how?: BuyHow) => void | Promise<void>;
  onOpenCase: (slug: string) => void;
  onExplore: () => void;
  /** Self-exclusion and weekly limit left, to disable the buy buttons up front. */
  limits: BuyLimits | null;
  /** A purchase is starting: every buy button waits. */
  buying: boolean;
  /** The member has not waived their right of withdrawal yet: the phone's confirmation step asks for it. */
  waiverNeeded: boolean;
  /** Where the side menu holds the list of collections (computer). */
  railSlot: HTMLElement | null;
  /** The app's footer: placed under the cards, so the sticky panel beside them never scrolls away (computer). */
  footer: ReactNode;
}) {
  const t = useT();
  const desktop = useDesktop();
  const rootRef = useRef<HTMLDivElement>(null);
  const refresh = useMediaRefresh();
  // Data already seen: shown immediately, then refreshed in the background.
  const [list, setList] = useState<MyCollection[] | null>(() => cachedListing()?.collections ?? null);
  /** The collection the member picked (null: the first of the list). */
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, Collection>>(() => { const f = cachedListing()?.first; return f ? { [f.series.slug]: f } : {}; });

  // List + details of the most recent one in a single request.
  useEffect(() => {
    let alive = true;
    loadListing().then((l) => {
      if (!alive) return;
      setList(l.collections);
      // The collection stays open as long as it is still listed.
      setOpen((cur) => (cur && l.collections.some((c) => c.slug === cur) ? cur : null));
      const first = l.first;
      if (first) setDetails((d) => ({ ...d, [first.series.slug]: first }));
    }).catch(() => alive && setList((cur) => cur ?? []));
    return () => { alive = false; };
  }, [version, refresh]);

  const inProgress = list?.filter((c) => !isComplete(c)) ?? [];
  const done = list?.filter(isComplete) ?? [];
  const shown = open ?? (inProgress[0] ?? done[0])?.slug ?? null;
  // The collection picked by default stays put (a purchase that completes it must not jump to another collection).
  if (open === null && shown) setOpen(shown);

  // Details of the collection shown, and refresh after a purchase.
  useEffect(() => {
    if (!shown) return;
    let alive = true;
    loadDetail(shown).then((c) => alive && setDetails((d) => ({ ...d, [shown]: c }))).catch(() => {});
    return () => { alive = false; };
  }, [shown, version, refresh]);

  const go = (slug: string) => {
    const c = cachedDetail(slug);
    if (c) setDetails((d) => ({ ...d, [slug]: c }));
    setOpen(slug);
    scrollToTop(rootRef.current);
  };
  /** A collection changed here (decraft): kept in the shared cache too, and the list (shards, duplicates) refreshed. */
  const changed = (c: Collection) => {
    storeDetail(c);
    setDetails((d) => ({ ...d, [c.series.slug]: c }));
    loadListing().then((l) => setList(l.collections)).catch(() => {});
  };

  const rail = desktop && railSlot && list && list.length > 0 && createPortal(<SeriesList list={list} current={shown} onPick={go} variant="rail" />, railSlot);
  if (list === null) return <><CollectionSkeleton />{footer}</>;
  if (list.length === 0) {
    return (
      <>
        <section className="section cempty">
          <h2>{t("Your collection is empty")}</h2>
          <p className="sub">{t("Open your first case to get a photo.")}</p>
          <button className="btn btn-primary" onClick={onExplore}>{t("Explore drops")}</button>
        </section>
        {footer}
      </>
    );
  }
  const coll = shown ? details[shown] ?? null : null;
  return (
    <div ref={rootRef}>
      {rail}
      {coll && coll.series.slug === shown
        ? <CollectionView key={shown} coll={coll} info={list.find((c) => c.slug === shown)} list={list} onPick={go}
            onCraft={(k) => onCraft(coll, k)} onChange={changed} onBuy={(k, q, how) => onBuy(coll, k, q, how)}
            onOpenCase={onOpenCase} limits={limits} buying={buying} waiverNeeded={waiverNeeded} footer={footer} />
        : <><CollectionSkeleton />{footer}</>}
    </div>
  );
}

function CollectionSkeleton() {
  const t = useT();
  return (
    <div className="cview" aria-busy="true" aria-label={t("Loading")}>
      <div className="cmain">
        <div className="sk sk-line w40" /><div className="sk sk-line w30" />
        <div className="cgrid">{Array.from({ length: 12 }, (_, i) => <div key={i} className="sk sk-tile" />)}</div>
      </div>
    </div>
  );
}

/** Check mark, in a row of the list or next to a count. */
const Check = ({ size = 10 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
);
const Chevron = ({ up = false, size = 14 }: { up?: boolean; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} /></svg>
);

/**
 * Every collection of the member, with a search: in the side menu (computer) or in a sheet (phone). In progress first,
 * then complete; each row shows the cover, title, creator, a progress bar and owned/total. The one shown is highlighted.
 */
function SeriesList({ list, current, onPick, variant }: { list: MyCollection[]; current: string | null; onPick: (slug: string) => void; variant: "rail" | "sheet" }) {
  const t = useT();
  const [q, setQ] = useState("");
  const needle = fold(q.trim());
  const hits = needle ? list.filter((c) => fold(`${c.title} ${c.creator.displayName} ${c.creator.handle}`).includes(needle)) : list;
  const groups = [
    { key: "progress", label: t("In progress"), items: hits.filter((c) => !isComplete(c)) },
    { key: "done", label: t("Complete"), items: hits.filter(isComplete) },
  ];
  const sheet = variant === "sheet";
  return (
    <div className={`slist slist-${variant}`}>
      <label className="slist-search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={sheet ? t("Search a series or a creator") : t("Search a series")} aria-label={t("Search a series or a creator")} />
      </label>
      {groups.map((g) => g.items.length > 0 && (
        <Fragment key={g.key}>
          <div className="slist-h">{g.label} · {g.items.length}</div>
          {g.items.map((c) => {
            const on = c.slug === current, full = isComplete(c);
            const pct = `${c.total ? Math.min(100, (c.owned / c.total) * 100) : 0}%`;
            const count = <span className={`srow-n${full ? " ok" : ""}`}>{full && <Check />}{c.owned}/{c.total}</span>;
            const bar = <span className={`srow-bar${full ? " ok" : ""}`}><i style={{ width: pct }} /></span>;
            return (
              <button key={c.slug} className={`srow${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={() => onPick(c.slug)}
                onMouseEnter={() => prefetchDetail(c.slug)} onFocus={() => prefetchDetail(c.slug)} onTouchStart={() => prefetchDetail(c.slug)}>
                <span className="srow-th" style={coverBackground(c.slug, c.coverUrl)} />
                {sheet ? (
                  <span className="srow-txt">
                    <span className="srow-l1"><span className="srow-t">{c.title}</span>{count}</span>
                    <span className="srow-l2"><span className="srow-c">{c.creator.displayName}</span>{bar}</span>
                  </span>
                ) : (
                  <span className="srow-txt">
                    <span className="srow-t">{c.title}</span>
                    <span className="srow-l2"><span className="srow-c">{c.creator.displayName}</span>{bar}{count}</span>
                  </span>
                )}
                {sheet && <span className="srow-cur">{on && <svg width="20" height="20" viewBox="0 0 24 24" role="img" aria-label={t("Collection shown")}><circle cx="12" cy="12" r="11" fill="currentColor" /><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="var(--bg)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>}</span>}
              </button>
            );
          })}
        </Fragment>
      ))}
      {hits.length === 0 && <p className="slist-none">{t("No series found.")}</p>}
    </div>
  );
}

/** Bottom sheet of the phone layout: closes with its ✕, the backdrop or Escape; the page behind does not scroll. */
export function Sheet({ label, onClose, children, locked = false }: { label: string; onClose: () => void; children: ReactNode;
  /** Something is in progress (a payment starting): the sheet cannot be closed meanwhile. */
  locked?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  const lock = useRef(locked);
  useEffect(() => { close.current = onClose; lock.current = locked; });
  const tryClose = () => { if (!lock.current) close.current(); };
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (!lock.current) close.current(); return; }
      // aria-modal: Tab cycles inside the sheet.
      if (e.key !== "Tab" || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])")];
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (e.shiftKey && (at === first || at === ref.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (at === last || !ref.current.contains(at))) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", key);
    const html = document.documentElement, overflow = html.style.overflow;
    html.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", key); html.style.overflow = overflow; before?.focus?.(); };
  }, []);
  return createPortal(
    <div className="sheet-back" onClick={tryClose}>
      <section ref={ref} className="sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <span className="sheet-grip" aria-hidden="true" />
        <div className="sheet-h">
          <h2>{label}</h2>
          <button className="sheet-x" onClick={tryClose} disabled={locked} aria-label={t("Close")}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
        </div>
        {children}
      </section>
    </div>,
    document.body,
  );
}

type Filter = "all" | "owned" | "missing";
type SheetState = null | "series" | "get" | { k: BuyCase; q: 1 | 10 };

/**
 * One collection. Computer: a one-line header, the filters, a 6-column grid of cards (owned first, then « Missing »)
 * and the « Complete the collection » panel on the right. Phone: the title opens the list of collections, a 3-column
 * grid, and a buy bar above the tab bar; its ×1 / ×10 open a confirmation step (legal sentence, odds, consent) first.
 */
function CollectionView({ coll, info, list, onPick, onCraft, onChange, onBuy, onOpenCase, limits, buying, waiverNeeded, footer }: {
  coll: Collection;
  /** The collection's line in "my collections" (creator, cover), when known. */
  info?: MyCollection;
  list: MyCollection[];
  onPick: (slug: string) => void;
  onCraft: (c: CraftCase) => void;
  /** The collection after a decraft (fewer copies, more shards). */
  onChange: (c: Collection) => void;
  onBuy: BuyFn;
  /** Opens a case's page (its odds). */
  onOpenCase: (slug: string) => void;
  limits: BuyLimits | null;
  buying: boolean;
  waiverNeeded: boolean;
  footer: ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  /** The confirmation step's « Pay » is running: that sheet stays open until it is done. */
  const [paying, setPaying] = useState(false);
  const flags = useFlags();
  const stickyTop = useStickyTop();
  const [filter, setFilter] = useState<Filter>("all");
  const [rarity, setRarity] = useState<string | null>(null);
  /** Full-size view: browses the owned photos shown in the grid, from `zoom`. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const [decrafting, setDecrafting] = useState(false);
  const [decraftMsg, setDecraftMsg] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  /** The case picked to buy or craft, when the collection has several. */
  const [caseSlug, setCaseSlug] = useState<string | null>(null);

  /** Shards a spare copy of `p` gives when decrafted. */
  const decraftValue = (p: Photo) => coll.tiers.find((x) => x.key === p.rarity)?.shards ?? 0;
  /** Copies of `p` that can go: all but one, never a foil. */
  const spareOf = (p: Photo) => (p.isBonus ? 0 : spareRegular(p.quantity, p.foils));
  const spares = coll.photos.filter((p) => spareOf(p) > 0);
  /** Spare copies of `p` that pay when decrafted (those already paid at draw time go last and give nothing). */
  const payingOf = (p: Photo) => Math.max(0, spareOf(p) - (p.paidSpares ?? 0));
  const sparesValue = spares.reduce((a, p) => a + payingOf(p) * decraftValue(p), 0);
  /** Every spare copy, one entry each. */
  const spareIds = spares.flatMap((p) => Array<string>(spareOf(p)).fill(p.id));
  const dupes = spareIds.length;
  /** Turns spare copies into shards: one copy per entry of `photoIds`. */
  const apply = (r: DecraftResult) => onChange({
    ...coll,
    shardBalance: r.balances[coll.series.id] ?? coll.shardBalance,
    photos: coll.photos.map((p) => (p.id in r.quantities ? { ...p, quantity: r.quantities[p.id] } : p)),
  });
  async function decraft(photoIds: string[]) {
    setDecrafting(true);
    try {
      const r = await decraftCopies(photoIds);
      apply(r);
      setDecraftMsg(t("+{n} ✦ shards", { n: r.gained }));
    } catch (e) {
      // A big lot goes in several requests: the ones before the failure did go through.
      const partial = (e as { partial?: DecraftResult | null }).partial;
      if (partial) apply(partial);
      setDecraftMsg((e as Error).message);
    } finally {
      setDecrafting(false);
    }
  }
  const decraftAll = () => {
    const ask = coll.foils > 0
      ? t("Turn your {n} duplicates into {shards} ✦ shards? You keep one copy of each photo, and all your foils.", { n: dupes, shards: sparesValue })
      : t("Turn your {n} duplicates into {shards} ✦ shards? You keep one copy of each photo.", { n: dupes, shards: sparesValue });
    if (window.confirm(ask)) {
      void decraft(spareIds);
    }
  };

  // Rarities from the rarest; the two rarest glow, like their cards elsewhere in the app.
  const tiersDesc = [...coll.tiers].reverse();
  const rank = (key: string) => { const i = tiersDesc.findIndex((x) => x.key === key); return i < 0 ? tiersDesc.length : i; };
  const regular = coll.photos.filter((p) => !p.isBonus).sort((a, b) => rank(a.rarity) - rank(b.rarity) || a.number - b.number);
  const bonuses = coll.photos.filter((p) => p.isBonus);
  const tierChips = tiersDesc.map((x) => {
    const all = regular.filter((p) => p.rarity === x.key);
    return { ...x, total: all.length, owned: all.filter((p) => p.quantity > 0).length };
  }).filter((x) => x.total > 0);
  const pass = (p: Photo) => (rarity ? p.rarity === rarity : true);
  const ownedList = filter === "missing" ? [] : [...regular.filter((p) => p.quantity > 0 && pass(p)), ...(rarity ? [] : bonuses.filter((p) => p.quantity > 0))];
  const missingList = filter === "owned" ? [] : [...regular.filter((p) => p.quantity === 0 && pass(p)), ...(rarity ? [] : bonuses.filter((p) => p.quantity === 0))];
  const missingRegular = missingList.filter((p) => !p.isBonus).length;
  const bonusLabel = (p: Photo) => (p.isBonus ? { label: t("Bonus"), color: tierOf(coll.tiers, p.rarity).color } : tierOf(coll.tiers, p.rarity));
  const viewable: ZoomCard[] = ownedList.flatMap((p) => p.imageUrl
    ? [{ key: p.id, imageUrl: p.imageUrl, kind: p.kind, title: p.title, number: p.number, tier: bonusLabel(p), foil: p.foils > 0,
        badge: p.foils > 0 ? t("Owned ×{n}, {foils} foil", { n: p.quantity, foils: p.foils }) : t("Owned ×{n}", { n: p.quantity }) }]
    : []);
  const openZoom = (p: Photo) => { const i = viewable.findIndex((v) => v.key === p.id); if (i >= 0) setZoom(i); };

  /** Photos still missing (bonus excluded). */
  const missing = coll.total - coll.owned;
  const complete = missing === 0;
  const pct = `${coll.total ? Math.min(100, (coll.owned / coll.total) * 100) : 0}%`;
  const title = coll.series.title;
  const cover = coverBackground(coll.series.slug, info?.coverUrl);
  const index = list.findIndex((c) => c.slug === coll.series.slug);

  // What the panel offers.
  const { canBuy, canCraft } = collectionOffer(coll, flags);
  const buyCase = coll.buyCases.find((k) => k.slug === caseSlug) ?? coll.buyCases[0];
  const craftCase = coll.craftCases.find((k) => k.slug === caseSlug) ?? coll.craftCases[0];
  const remaining = limits?.remainingCents ?? Infinity;
  const excludedUntil = limits?.selfExcludedUntil ?? null;
  const cheapest = Math.min(...coll.buyCases.map((k) => k.priceCents));
  const blocked = excludedUntil ? t("You are self-excluded until {date}.", { date: new Date(excludedUntil).toLocaleDateString(locale) })
    : remaining < cheapest ? t("Weekly spending limit reached.") : null;
  const buyOff = (k: BuyCase, q: 1 | 10) => buying || !!excludedUntil || (q === 10 ? k.bundlePriceCents : k.priceCents) > remaining;
  const panelOn = canBuy || canCraft || flags.decraft || complete;

  const stats = (
    <div className="cstats">
      <span className="cstats-n">{coll.owned}/{coll.total}</span>
      <span className={`cstats-bar${complete ? " ok" : ""}`} role="img" aria-label={t("Progress: {owned} photos of {total}", { owned: coll.owned, total: coll.total })}><i style={{ width: pct }} /></span>
      <span className="cstats-sep" aria-hidden="true" />
      <span className="cstats-d"><b>{dupes}</b> {t.plural(dupes, { one: "duplicate", other: "duplicates" })}</span>
      {coll.foils > 0 && <span className="cstats-f"><span className="foil-tag">{t.plural(coll.foils, { one: "{n} foil", other: "{n} foils" })}</span></span>}
      <span className="cstats-s">✦ {coll.shardBalance}<span className="mobile-only"> {t("shards")}</span></span>
    </div>
  );

  const panel = (mode: "panel" | "sheet") => (
    <GetPanel mode={mode} coll={coll} cover={cover} complete={complete} canBuy={canBuy} canCraft={canCraft} buyCase={buyCase} craftCase={craftCase}
      onPickCase={setCaseSlug} blocked={blocked} buyOff={buyOff} onOpenCase={onOpenCase}
      onBuy={mode === "panel" ? (k, q) => onBuy(k, q) : (k, q) => setSheet({ k, q })}
      onCraft={(k) => { setSheet(null); onCraft(k); }} dupes={dupes} sparesValue={sparesValue} decrafting={decrafting} onDecraftAll={decraftAll} decraftMsg={decraftMsg} />
  );

  const tile = (p: Photo) => {
    const tier = tierOf(coll.tiers, p.rarity);
    return <Tile key={p.id} p={p} label={p.isBonus ? t("Bonus") : tier.label} color={p.isBonus ? null : tier.color} top={!p.isBonus && rank(p.rarity) < 2}
      total={coll.total} onOpen={() => openZoom(p)} />;
  };

  return (
    <div className={`cview${panelOn ? " with-panel" : ""}`}>
      <div className="cmain">
        {/* Phone: the title is the collection switcher. */}
        <div className="cbar mobile-only" style={{ top: stickyTop }}>
          <button className="cbar-btn" onClick={() => setSheet("series")} aria-haspopup="dialog"
            aria-label={t("Change collection. Current collection: {title}", { title })}>
            <span className="cbar-th" style={cover} />
            <span className="cbar-txt">
              <span className="cbar-t"><span>{title}</span><Chevron size={16} /></span>
              <span className="cbar-c">
                {info && t("by {name}", { name: info.creator.displayName })}
                {list.length > 1 && index >= 0 && <>{info && " · "}{t("{i} of {n} collections", { i: index + 1, n: list.length })}</>}
              </span>
            </span>
          </button>
        </div>

        <header className="chead">
          <span className="chead-th desktop-only" style={cover} />
          <div className="chead-id desktop-only">
            <h2>{title}</h2>
            {info && <div className="chead-c">{withMark(t("by {name}", { name: MARK }), <b>{info.creator.displayName}</b>)} · @{info.creator.handle}</div>}
          </div>
          {stats}
        </header>

        <div className="cfilters">
          <div className="cseg" role="group" aria-label={t("Filter")}>
            {([["all", t("All"), coll.total], ["owned", t("Owned"), coll.owned], ["missing", t("Missing"), missing]] as const).map(([k, l, n]) => (
              <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l} <span>{n}</span></button>
            ))}
          </div>
          <div className="ctiers" role="group" aria-label={t("Filter by rarity")}>
            {tierChips.map((x) => (
              <button key={x.key} aria-pressed={rarity === x.key} style={{ "--c": x.color } as CSSProperties} onClick={() => setRarity(rarity === x.key ? null : x.key)}
                title={t("{label}: {owned}/{total} owned", { label: x.label, owned: x.owned, total: x.total })}>
                <i aria-hidden="true" />{x.label} <span>{x.owned}/{x.total}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="cgrid">
          {ownedList.map(tile)}
          {filter === "all" && ownedList.length > 0 && missingList.length > 0 && (
            <div className="cgrid-sep"><span>{t("Missing")} · {bonuses.some((b) => b.quantity === 0) && !rarity ? t("{n} + bonus", { n: missingRegular }) : missingRegular}</span><i /></div>
          )}
          {missingList.map(tile)}
        </div>
        {ownedList.length + missingList.length === 0 && <p className="note">{t("No photo matches this filter.")}</p>}
      </div>
      <div className="cfoot">{footer}</div>

      {panelOn && <aside className="cpanel desktop-only" aria-labelledby="cpanel-h"><h2 id="cpanel-h">{t("Complete the collection")}</h2>{panel("panel")}</aside>}

      {/* Phone: always one tap away from ×1 / ×10, without hiding the grid. */}
      {panelOn && (
        <section className="cbuy mobile-only" aria-label={t("Complete the collection")}>
          <div className="cbuy-l">
            <h2>{complete ? t("Series complete.") : t("Complete the collection")}</h2>
            <button onClick={() => setSheet("get")} aria-haspopup="dialog" className={blocked && canBuy ? "warn-t" : undefined}>
              {blocked && canBuy ? blocked : [canCraft && t("Craft"), flags.decraft && t("Duplicates")].filter(Boolean).join(" · ") || t("Details")}<Chevron up size={12} />
            </button>
          </div>
          {canBuy && buyCase && <CaseBuyButtons key={buyCase.slug} variant="bar" name={buyCase.name} priceCents={buyCase.priceCents} bundlePriceCents={buyCase.bundlePriceCents}
            onBuy={(q) => setSheet({ k: buyCase, q })} disabled={(q) => buyOff(buyCase, q)} />}
        </section>
      )}

      {sheet === "series" && (
        <Sheet label={t("My collections")} onClose={() => setSheet(null)}>
          <SeriesList list={list} current={coll.series.slug} onPick={(s) => { setSheet(null); onPick(s); }} variant="sheet" />
        </Sheet>
      )}
      {sheet === "get" && <Sheet label={t("Complete the collection")} onClose={() => setSheet(null)}>{panel("sheet")}</Sheet>}
      {sheet && typeof sheet === "object" && (
        <Sheet label={t("Confirm the purchase")} onClose={() => setSheet(null)} locked={paying}>
          <ConfirmBuy k={sheet.k} q={sheet.q} seriesTitle={title} creator={info?.creator.displayName} cover={cover} waiverNeeded={waiverNeeded}
            disabled={buyOff(sheet.k, sheet.q)} paying={paying} onOpenCase={onOpenCase} onCancel={() => setSheet(null)}
            onPay={async (waiver) => {
              setPaying(true);
              try { await onBuy(sheet.k, sheet.q, { confirmed: true, waiver }); } finally { setPaying(false); }
              setSheet(null);
            }} />
        </Sheet>
      )}

      {zoom !== null && viewable.length > 0 && <CardZoom cards={viewable} start={zoom} onClose={() => setZoom(null)} onReport={(c) => setReporting(c.key)}
        actions={(c) => {
          const p = coll.photos.find((x) => x.id === c.key);
          if (!flags.decraft || !p || spareOf(p) === 0) return null;
          return <button className="btn btn-shard czoom-wide" disabled={decrafting} onClick={() => void decraft([p.id])}>{t("Turn a copy into shards (+{n} ✦)", { n: payingOf(p) > 0 ? decraftValue(p) : 0 })}</button>;
        }} />}
      {reporting && <ReportDialog target={{ photoId: reporting }} onClose={() => setReporting(null)} />}
    </div>
  );
}

/** Replaces the MARK in a translated sentence with a node. */
function withMark(s: string, node: ReactNode) {
  const [a, b = ""] = s.split(MARK);
  return <>{a}{node}{b}</>;
}

const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);

/**
 * One card of the grid, framed in its rarity's colour (the two rarest glow), with a one-line caption under it.
 * Owned: the photo alone (only ×N for spare copies, and a play mark for a video), opens the zoom; caption « #N title ».
 * Missing: striped, with its number; caption: its rarity. The bonus stays locked until the series is complete.
 * Nothing is printed over an owned photo: the creator's image keeps all its room (some already carry their own text).
 */
function Tile({ p, label, color, top, total, onOpen }: { p: Photo; label: string; color: string | null; top: boolean; total: number; onOpen: () => void }) {
  const t = useT();
  const owned = p.quantity > 0;
  const foil = owned && p.foils > 0;
  const cls = `ctile${owned ? " own" : " miss"}${top ? " top" : ""}${p.isBonus ? " bonus" : ""}${foil ? " foil" : ""}`;
  const style = color ? ({ "--c": color } as CSSProperties) : undefined;
  const cell = (frame: ReactNode, caption: ReactNode, title?: string) => (
    <div className="ctile-cell" style={style} title={title}>
      {frame}
      <span className="ctile-lbl">{caption}</span>
    </div>
  );
  if (!owned) {
    if (p.isBonus) {
      return cell(
        <div className={cls} role="img" aria-label={t("Bonus photo, locked until {n}/{n}", { n: total })}>
          <div className="ctile-in ctile-lock">
            <span className="ctile-lockpill"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>{t("Locked")}</span>
            <b>{t("Bonus photo")}</b><small>{t("at {n}/{n}", { n: total })}</small>
          </div>
        </div>,
        <span className="ctile-lbl-t">{t("Bonus")}</span>,
      );
    }
    return cell(
      <div className={cls} role="img" aria-label={t("#{n}, missing", { n: p.number })}>
        <div className="ctile-in"><i aria-hidden="true" /><b>#{pad(p.number)}</b><small>{t("To find")}</small></div>
      </div>,
      <><i className="ctile-dot" aria-hidden="true" /><span className="ctile-lbl-t">{label}</span></>,
      `#${pad(p.number)} · ${label} · ${t("To find")}`,
    );
  }
  const body = (
    <>
      {p.imageUrl && <Media src={p.thumbUrl ?? p.imageUrl} kind={p.kind} alt="" thumb />}
      {foil && <i className="foil-sheen" aria-hidden="true" />}
      {p.quantity > 1 && <span className="ctile-dup">×{p.quantity}</span>}
      {foil && <span className="foil-tag">{p.foils > 1 ? `${t("Foil")} ×${p.foils}` : t("Foil")}</span>}
      {p.kind === "video" && <span className="ctile-vid" aria-hidden="true"><svg width="8" height="8" viewBox="0 0 10 10"><path d="M2 1l7 4-7 4z" fill="#fff" /></svg></span>}
      {p.removed && <span className="removed-tag" title={t("Taken down by a moderator")}>{t("Removed")}</span>}
    </>
  );
  const name = `#${p.number} ${p.title}, ${label}${p.quantity > 1 ? ` ×${p.quantity}` : ""}${foil ? `, ${t.plural(p.foils, { one: "{n} foil", other: "{n} foils" })}` : ""}`;
  return cell(
    <div className={cls}>
      {p.imageUrl ? <button className="ctile-in" onClick={onOpen} aria-label={name}>{body}</button> : <div className="ctile-in" role="img" aria-label={name}>{body}</div>}
    </div>,
    <><b className="ctile-lbl-n">{p.isBonus ? t("Bonus") : `#${pad(p.number)}`}</b><span className="ctile-lbl-t">{p.title}</span></>,
    `${p.isBonus ? t("Bonus") : `#${pad(p.number)}`} · ${p.title} · ${label}`,
  );
}

/** The case bought or crafted: its name, or a menu to pick one when the collection has several. */
function CaseName<K extends { slug: string; name: string }>({ cases, current, onPick }: { cases: K[]; current: K; onPick: (slug: string) => void }) {
  const t = useT();
  if (cases.length < 2) return <b className="get-name">{current.name}</b>;
  return (
    <select className="get-select" value={current.slug} onChange={(e) => onPick(e.target.value)} aria-label={t("Choose a case")}>
      {cases.map((k) => <option key={k.slug} value={k.slug}>{k.name}</option>)}
    </select>
  );
}

/**
 * « Complete the collection »: Buy (×1 / ×10, odds, consent, limits), Craft (shards gauge), Duplicates, and the
 * sentence that a draw cannot target a photo. Folds to « Series complete » plus Craft and Duplicates once nothing is missing.
 * `mode`: the computer's right panel (buys straight through the app's flow) or the phone's sheet (×1 / ×10 ask first).
 */
function GetPanel({ mode, coll, cover, complete, canBuy, canCraft, buyCase, craftCase, onPickCase, blocked, buyOff, onOpenCase, onBuy, onCraft,
  dupes, sparesValue, decrafting, onDecraftAll, decraftMsg }: {
  mode: "panel" | "sheet"; coll: Collection; cover: CSSProperties; complete: boolean; canBuy: boolean; canCraft: boolean;
  buyCase: BuyCase | undefined; craftCase: CraftCase | undefined; onPickCase: (slug: string) => void;
  blocked: string | null; buyOff: (k: BuyCase, q: 1 | 10) => boolean; onOpenCase: (slug: string) => void;
  onBuy: (k: BuyCase, q: 1 | 10) => void | Promise<void>; onCraft: (c: CraftCase) => void;
  dupes: number; sparesValue: number; decrafting: boolean; onDecraftAll: () => void; decraftMsg: string | null;
}) {
  const t = useT();
  const flags = useFlags();
  const legal = <p className="get-legal">{t("Each opening is a random draw: you cannot choose a photo, but within the drawn rarity, missing photos come first.")}</p>;
  return (
    <div className={`get get-${mode}`}>
      {complete && (
        <div className="get-done"><Check size={18} /><p>{t("Series complete.")} {t("Further openings would only give duplicates, so shards.")}</p></div>
      )}

      {canBuy && buyCase && (
        <div className="get-sec">
          <div className="get-case">
            <span className="get-case-th" style={cover} />
            <span className="get-case-txt"><span className="get-k">{t("Buy")}</span><CaseName cases={coll.buyCases} current={buyCase} onPick={onPickCase} /></span>
            {mode === "sheet" && coll.buyCases.length < 2 && <button className="auth-link inline" onClick={() => onOpenCase(buyCase.slug)}>{t("See the odds")}</button>}
          </div>
          {blocked && <p className="warn">{blocked}</p>}
          <CaseBuyButtons key={buyCase.slug} variant="big" name={buyCase.name} priceCents={buyCase.priceCents} bundlePriceCents={buyCase.bundlePriceCents}
            onBuy={(q) => onBuy(buyCase, q)} disabled={(q) => buyOff(buyCase, q)} />
          <CaseRates rates={buyCase.rates} />
          {(mode === "panel" || coll.buyCases.length > 1) && <button className="auth-link inline get-odds" onClick={() => onOpenCase(buyCase.slug)}>{t("See the odds")}</button>}
          <PurchaseConsent />
          {mode === "sheet" && legal}
        </div>
      )}

      {canCraft && (
        <div className="get-sec">
          {coll.craftCases.length === 0 || !craftCase
            ? <><span className="get-k">{t("Craft")}</span><p className="note">{t("No case of this collection is available to craft right now.")}</p></>
            : <>
              <div className="get-row"><span className="get-k">{t("Craft")}</span><b className="shards">{craftCase.cost} ✦</b></div>
              <CaseName cases={coll.craftCases} current={craftCase} onPick={onPickCase} />
              <div className="get-gauge">
                <div className="get-meter" role="progressbar" aria-label={t("Shards")} aria-valuenow={coll.shardBalance} aria-valuemin={0} aria-valuemax={craftCase.cost}>
                  <i style={{ width: `${Math.min(100, (coll.shardBalance / Math.max(1, craftCase.cost)) * 100)}%` }} />
                </div>
                <b className="shards">✦ {coll.shardBalance} / {craftCase.cost}</b>
              </div>
              <button className={`get-craft${coll.shardBalance < craftCase.cost ? " short" : ""}`} disabled={coll.shardBalance < craftCase.cost} onClick={() => onCraft(craftCase)}>
                {coll.shardBalance < craftCase.cost ? t("Missing {n} ✦", { n: craftCase.cost - coll.shardBalance }) : t("Craft & open")}
              </button>
            </>}
        </div>
      )}

      {flags.decraft && (
        <div className="get-sec">
          <div className="get-row"><span className="get-k">{t("Duplicates")}</span>
            <b>{t.plural(dupes, { one: "{n} duplicate", other: "{n} duplicates" })}{sparesValue > 0 && <> · <span className="shards">+{sparesValue} ✦</span></>}</b>
          </div>
          {sparesValue > 0
            ? <button className="get-turn" disabled={decrafting} onClick={onDecraftAll}>{t("Turn all into shards")}</button>
            : <p className="note">{t("No duplicate to turn into shards.")}</p>}
          {coll.foils > 0 && <p className="note">{t("Your foils are kept: they are never turned into shards.")}</p>}
          {decraftMsg && <p className="note" role="status">{decraftMsg}</p>}
        </div>
      )}

      {canBuy && mode === "panel" && legal}
    </div>
  );
}

/**
 * Phone: the step between ×1 / ×10 and the payment. It shows what is bought, the sentence that a draw cannot target a
 * photo, the odds and the consent note; before the first purchase it also holds the waiver box (no second dialog).
 * Paying runs the app's purchase flow as already confirmed (no extra ×10 dialog).
 */
function ConfirmBuy({ k, q, seriesTitle, creator, cover, waiverNeeded, disabled, paying, onOpenCase, onCancel, onPay }: {
  k: BuyCase; q: 1 | 10; seriesTitle: string; creator?: string; cover: CSSProperties; waiverNeeded: boolean; disabled: boolean; paying: boolean;
  onOpenCase: (slug: string) => void; onCancel: () => void; onPay: (waiver: boolean) => Promise<void>;
}) {
  const t = useT();
  const [ticked, setTicked] = useState(false);
  const price = q === 10 ? k.bundlePriceCents : k.priceCents;
  const pay = () => void onPay(waiverNeeded && ticked);
  return (
    <div className="cconfirm">
      <div className="cconfirm-item">
        <span className="cconfirm-th" style={cover} />
        <span className="cconfirm-txt"><b>{k.name} ×{q}</b><small>{seriesTitle}{creator && ` · ${creator}`}</small></span>
        <b className="cconfirm-p">{eur(price)}</b>
      </div>
      <p className="get-legal">{t("Each opening is a random draw: you cannot choose a photo, but within the drawn rarity, missing photos come first.")}</p>
      <CaseRates rates={k.rates} />
      <button className="auth-link inline cconfirm-odds" onClick={() => onOpenCase(k.slug)}>{t("See the odds")}</button>
      {q === 10 && <p className="cconfirm-ten">{withMark(t("You are about to spend {price} on a ×10 opening of {title}. This purchase cannot be undone.", { price: MARK, title: seriesTitle }), <b>{eur(price)}</b>)}</p>}
      <PurchaseConsent />
      {waiverNeeded && <p className="cconfirm-waiver">{t("The content is delivered digitally as soon as you open a case. By law, you can only get it immediately if you give up your 14-day right of withdrawal.")}</p>}
      {waiverNeeded && (
        <label className="check">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span>{withMark(t("I request immediate delivery of the digital content and I acknowledge that I lose my right of withdrawal once it is delivered ({link}).", { link: MARK }), <Link href="/legal/cgv" target="_blank">{t("Terms of Sale")}</Link>)}</span>
        </label>
      )}
      <button className="btn btn-primary cconfirm-pay" disabled={disabled || paying || (waiverNeeded && !ticked)} onClick={pay}>{t("Pay {price}", { price: eur(price) })}</button>
      <button className="cconfirm-cancel" onClick={onCancel} disabled={paying}>{t("Cancel")}</button>
    </div>
  );
}
