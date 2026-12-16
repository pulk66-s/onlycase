"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useT } from "@/i18n/provider";
import { Pack } from "./pack";
import { useFlags } from "./flags";
import { StreakPanel } from "./streaks";
import { PlanList } from "./subscriptions";
import { prefetchCase } from "./case-cache";
import { FavStar, StarIcon, useFavourites } from "./favourites";
import { MARK } from "./marks";
import { TopCreators } from "./top-creators";
import { AdStrip, publishAdPool, useFeedSlots } from "./ads";
import {
  ActiveChips, defaultSort, FilterBar, FilterSheet, NO_FILTERS, searchQueryOf, SortSelect, useActiveFilters, useSortLabel,
  type Filters, type Mode,
} from "./explore-filters";
import {
  api, eur, type CaseHit, type CreatorPublic, type CreatorSummary, type MarketCase, type PlanOffer, type RecoCase, type RecoReason,
  type SearchResult, type SeriesHit,
} from "./types";

type CardCase = MarketCase & Partial<Pick<CaseHit, "onSale" | "isNew" | "collection">>;

/** What the member has of the case's series, or « new »: the only badges a card carries (nothing about stock or trends). */
function useCaseBadge() {
  const t = useT();
  return (c: CardCase) => {
    const k = c.collection;
    if (k && k.complete) return t("Complete · {owned}/{total}", { owned: k.owned, total: k.total });
    if (k && k.owned > 0) return t("Continue · {owned}/{total}", { owned: k.owned, total: k.total });
    // « Nouveauté » only for a case one can still open.
    if (c.isNew && c.onSale !== false) return t("New drop");
    return undefined;
  };
}

/** « 2,99 € la case »: the amount in bold, the words regular; both prices of a card are written the same way. */
function Price({ text, cents }: { text: (price: string) => string; cents: number }) {
  const [before, after] = text(MARK).split(MARK);
  return <span>{before}<b>{eur(cents)}</b>{after}</span>;
}

/**
 * A case, as a card (computer) or a row (phone): cover, ☆, name, series and creator, rarities, both prices written the
 * same way, and « Voir la case ». A case no longer on sale keeps its place with its image greyed and « Plus en vente ».
 */
function CaseCard({ c, onOpen, onCreator, onCollection, badge }: {
  c: CardCase; onOpen: (slug: string) => void; onCreator?: (handle: string) => void; onCollection?: () => void; badge?: string;
}) {
  const t = useT();
  const off = c.onSale === false;
  const owns = (c.collection?.owned ?? 0) > 0;
  const prefetch = off ? undefined : () => prefetchCase(c.slug);
  return (
    <article className={`mcase${off ? " off" : ""}`} onMouseEnter={prefetch} onFocus={prefetch} onTouchStart={prefetch}>
      <button className="mcase-cover" onClick={() => onOpen(c.slug)} aria-label={t("View {name}", { name: c.name })}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" /> : <Pack title={c.series.title} still />}
        {badge && <span className="mcase-badge">{badge}</span>}
      </button>
      <FavStar slug={c.slug} className="mcase-star" />
      <div className="mcase-body">
        {badge && <span className="mcase-tag">{badge}</span>}
        <h3><button className="mcase-name" onClick={() => onOpen(c.slug)}>{c.name}</button></h3>
        <p className="mcase-meta">
          <span>{c.series.title}<span className="mcase-dot"> · {t.plural(c.series.photoCount, { one: "{n} photo", other: "{n} photos" })}</span></span>
          {onCreator
            ? <span className="mcase-by"><span className="mcase-by-w">{t("by")} </span><button className="mcase-creator" onClick={() => onCreator(c.creator.handle)}>{c.creator.displayName}</button></span>
            : <span className="mcase-by"><span className="mcase-by-w">{t("by")} </span><b>{c.creator.displayName}</b></span>}
        </p>
        <div className="dots" role="img" aria-label={c.tiers.filter((x) => x.count > 0).map((x) => `${x.count} ${x.label}`).join(", ")}>
          {c.tiers.filter((x) => x.count > 0).map((x) => (
            <span key={x.label} className="rate" style={{ "--c": x.color } as CSSProperties} title={x.label}><i className="dot" />{x.count}</span>
          ))}
        </div>
        {off ? (
          <>
            <p className="mcase-off"><b>{t("No longer on sale.")}</b>{owns && <> {t("Your photos stay in your collection.")}</>}</p>
            {owns && onCollection
              ? <button className="btn btn-outline btn-sm mcase-cta" onClick={onCollection}>{t("See my collection")}</button>
              : <button className="btn btn-outline btn-sm mcase-cta" onClick={() => onOpen(c.slug)}>{t("See the case")}</button>}
          </>
        ) : (
          <>
            {/* Both prices in the same size and weight: the bundle is not pushed over the single case. */}
            <p className="mcase-prices">
              <Price text={(price) => t("{price} per case", { price })} cents={c.priceCents} />
              <span className="mcase-sep" aria-hidden> · </span>
              <Price text={(price) => t("{price} for 10", { price })} cents={c.bundlePriceCents} />
            </p>
            <button className="btn btn-outline btn-sm mcase-cta" onClick={() => onOpen(c.slug)}>{t("See the case")}</button>
          </>
        )}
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
      // No « trending » badge: it would push buying (legal rule of the Explorer).
      case "trending": return undefined;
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

/** Explorer's « Tout | ★ Favoris | Top » selector; « Top » (« Top créateurs ») is in the side menu on a computer. */
export type ExploreMode = Mode | "top";

export function ExploreView({ creatorHandle, mode, onMode, onOpenCase, onOpenCreator, onOpenCollection, onMessage, onBack, onSubscribe, subscribedPlans, toast }: {
  creatorHandle: string | null; mode: ExploreMode; onMode: (m: ExploreMode) => void;
  onOpenCase: (slug: string) => void; onOpenCreator: (handle: string) => void; onOpenCollection: () => void; onMessage: (handle: string) => void; onBack: () => void;
  onSubscribe: (p: PlanOffer) => void; subscribedPlans: Set<string>; toast: (m: string) => void;
}) {
  const t = useT();
  const flags = useFlags();
  const [creator, setCreator] = useState<CreatorPublic | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!creatorHandle) return;
    setError("");
    try { setCreator(await api<CreatorPublic>(`/api/creators/${creatorHandle}`)); } catch (e) { setError((e as Error).message); }
  }, [creatorHandle]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  if (!creatorHandle && mode === "top") {
    // « Tous les créateurs »: the Explorer's « Tout » tab, listing the creators.
    const showAll = () => { kept = { q: "", f: { ...NO_FILTERS, type: "creators" } }; onMode("all"); };
    return <TopCreators tabs={<ExploreTabs mode={mode} onMode={onMode} />} onOpenCreator={onOpenCreator} onShowAll={showAll} />;
  }
  if (!creatorHandle && mode !== "top") return <ExploreSearch mode={mode} onMode={onMode} onOpenCase={onOpenCase} onOpenCreator={onOpenCreator} onOpenCollection={onOpenCollection} />;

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

/** Filters and text kept while the member opens a case and comes back. */
let kept: { q: string; f: Filters } = { q: "", f: NO_FILTERS };

/** « Tout | ★ Favoris (n) | Top »: « Top » only on a phone (the side menu has it on a computer). */
function ExploreTabs({ mode, onMode }: { mode: ExploreMode; onMode: (m: ExploreMode) => void }) {
  const t = useT();
  const fav = useFavourites();
  return (
    <div className="xtabs" role="tablist" aria-label={t("Show")}>
      <button type="button" role="tab" aria-selected={mode === "all"} className={mode === "all" ? "on" : undefined} onClick={() => onMode("all")}>{t("Everything")}</button>
      <button type="button" role="tab" aria-selected={mode === "favourites"} className={mode === "favourites" ? "on" : undefined} onClick={() => onMode("favourites")}>
        <StarIcon on={false} size={14} />{t("Favourites")} <span className="xtabs-n">{fav.count}</span>
      </button>
      <button type="button" role="tab" aria-selected={mode === "top"} className={`mobile-only${mode === "top" ? " on" : ""}`} onClick={() => onMode("top")}>{t("Top")}</button>
    </div>
  );
}

const SearchIcon = () => <svg className="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5" /></svg>;

/** Explorer: « Tout | ★ Favoris | Top », the search over creators, series and cases, the filters and the sort, all on the server. */
function ExploreSearch({ mode, onMode, onOpenCase, onOpenCreator, onOpenCollection }: {
  mode: Mode; onMode: (m: ExploreMode) => void; onOpenCase: (slug: string) => void; onOpenCreator: (handle: string) => void; onOpenCollection: () => void;
}) {
  const t = useT();
  const fav = useFavourites();
  const badge = useCaseBadge();
  const sortLabel = useSortLabel();
  const [q, setQ] = useState(kept.q);
  const [f, setF] = useState<Filters>(kept.f);
  /** The last answer, with the tab it was asked for: the Favoris tab never shows « Tout » results, even for an instant. */
  const [answer, setAnswer] = useState<{ mode: Mode; r: SearchResult } | null>(null);
  const res = answer?.mode === mode ? answer.r : null;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [reco, setReco] = useState<RecoCase[]>([]);
  const seq = useRef(0);
  useEffect(() => { kept = { q, f }; }, [q, f]);
  const set = useCallback((patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch })), []);
  const chips = useActiveFilters(f, mode, set);
  const sort = f.sort || defaultSort(mode);
  const query = searchQueryOf(q, f, mode);
  // The Favoris list follows the stars (a case un-starred here leaves it, « Annuler » brings it back).
  const favVersion = mode === "favourites" ? fav.version : 0;

  useEffect(() => {
    const id = ++seq.current;
    queueMicrotask(() => { if (id === seq.current) setLoading(true); });
    const timer = setTimeout(async () => {
      try {
        const r = await api<SearchResult>(`/api/search?${query}`);
        if (id === seq.current) { setAnswer({ mode, r }); setError(""); }
      } catch (e) { if (id === seq.current) setError((e as Error).message); }
      finally { if (id === seq.current) setLoading(false); }
    }, 220);
    return () => clearTimeout(timer);
  }, [query, favVersion, mode]);

  const plain = mode === "all" && !q.trim() && chips.length === 0 && !f.sort;
  useEffect(() => {
    if (!plain) return;
    // The shelf is a bonus: a failure here must not break the page.
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => setReco([]));
  }, [plain]);

  /** A series result lists that series' cases (its title as the search, cases only), without picking one for the member. */
  const openSeries = (s: SeriesHit) => {
    setQ(s.title); set({ type: "cases" });
    window.scrollTo({ top: 0 }); document.querySelector(".scroll")?.scrollTo({ top: 0 });
  };
  const switchMode = (m: ExploreMode) => { if (m !== mode) { set({ sort: "" }); onMode(m); } };
  const reset = () => setF({ ...NO_FILTERS });
  const total = res ? res.total.creators + res.total.series + res.total.cases : null;
  const onlyCases = !!res && res.creators.length === 0 && res.series.length === 0;
  const resetVisible = chips.length > 0 || !!f.sort;

  let summary: string | null = null;
  if (res && total !== null) {
    if (mode === "favourites") {
      const off = res.cases.filter((c) => !c.onSale).length, on = res.cases.length - off;
      summary = t.plural(total, { one: "{n} favourite", other: "{n} favourites" });
      if (total > 0) summary += ` · ${t("{on} on sale, {off} no longer on sale", { on, off })}`;
    } else {
      summary = onlyCases ? t.plural(total, { one: "{n} case", other: "{n} cases" }) : t.plural(total, { one: "{n} result", other: "{n} results" });
    }
  }
  const [summaryCount, ...summaryRest] = (summary ?? "").split(" · ");

  const tabs = <ExploreTabs mode={mode} onMode={switchMode} />;
  const search = (
    <div className="sb xsearch">
      <div className="sb-field">
        <SearchIcon />
        <input type="search" enterKeyHint="search" autoComplete="off" spellCheck={false} value={q} onChange={(e) => setQ(e.target.value)}
          placeholder={mode === "favourites" ? t("Search your favourites") : t("Search for a creator, a series or a case")}
          aria-label={mode === "favourites" ? t("Search your favourites") : t("Search for a creator, a series or a case")} />
        {loading && <span className="sb-spin" role="status" aria-label={t("Searching")} />}
        {q && (
          <button className="sb-clear" aria-label={t("Clear search")} onClick={() => setQ("")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        )}
      </div>
    </div>
  );

  // Sponsored strips (flag `sponsored`) in the list of all drops, never among the member's favourites.
  const adSlots = useFeedSlots(mode === "favourites" || !res ? 0 : res.cases.length);
  // The creator design previewed by admins shows one of the drops listed here.
  useEffect(() => { if (res && mode !== "favourites") publishAdPool(res.cases); }, [res, mode]);

  const noFavourites = mode === "favourites" && fav.count === 0 && res?.total.cases === 0 && !q.trim() && chips.length === 0;
  const empty = res && total === 0 && !noFavourites;

  return (
    <div className="explore">
      <h1 className="xtitle mobile-only">{t("Explore")}</h1>
      <div className="xhead explore-hero">
        <div className="xhead-desk desktop-only">{tabs}{search}</div>
        <div className="xhead-mob mobile-only">{search}{tabs}</div>
      </div>
      {!noFavourites && (
        <>
          <div className="desktop-only"><FilterBar f={f} set={set} mode={mode} /></div>
          <div className="xmchips mobile-only">
            <button type="button" className="xfilters-btn" onClick={() => setSheet(true)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4" /></svg>
              {t("Filters")}{chips.length > 0 && <> · {chips.length}</>}
            </button>
            <ActiveChips chips={chips} />
          </div>
          <div className="xbar">
            <span className="xsum">{summary && <><b>{summaryCount}</b>{summaryRest.length > 0 && <> · {summaryRest.join(" · ")}</>}{mode === "all" && <span className="desktop-only"> · {lowerFirst(sortLabel(mode, sort))}</span>}</>}</span>
            {resetVisible && <button type="button" className="xreset" onClick={reset}><span className="desktop-only">{t("Reset the filters")}</span><span className="mobile-only">{t("Reset")}</span></button>}
            <span className="desktop-only"><SortSelect mode={mode} sort={sort} onChange={(s) => set({ sort: s === defaultSort(mode) ? "" : s })} /></span>
          </div>
        </>
      )}
      {error && <p className="auth-msg error">{error}</p>}

      {noFavourites && (
        <div className="xempty">
          <span className="xempty-i"><StarIcon on={false} size={26} /></span>
          <h2>{t("No favourites yet.")}</h2>
          <p>{t("Tap ☆ on a case to find it here.")}</p>
          <button type="button" className="btn btn-outline" onClick={() => switchMode("all")}>{t("Browse the cases")}</button>
        </div>
      )}
      {empty && (
        <div className="xempty">
          <svg className="xempty-glass" viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6" /></svg>
          <h2>{q.trim()
            ? (chips.length ? t("No result for “{q}” with these filters", { q: q.trim() }) : t("No result for “{q}”", { q: q.trim() }))
            : t("No result with these filters")}</h2>
          {chips.length > 0 && (
            <>
              <p>{t("Try removing a filter:")}</p>
              <div className="xempty-chips">
                <ActiveChips chips={chips} className="plain" />
                <button type="button" className="btn btn-primary btn-sm" onClick={reset}>{t("Reset the filters")}</button>
              </div>
            </>
          )}
        </div>
      )}

      {plain && reco.length > 0 && <Recommended items={reco} onOpen={onOpenCase} onCreator={onOpenCreator} />}
      {res && res.creators.length > 0 && (
        <section className="xsec">
          <h2 className="xsec-h">{t("Creators")} · {res.total.creators}</h2>
          <div className="xcreators">{res.creators.map((c) => <CreatorRow key={c.handle} c={c} onOpen={onOpenCreator} />)}</div>
        </section>
      )}
      {res && res.series.length > 0 && (
        <section className="xsec">
          <h2 className="xsec-h">{t("Collections")} · {res.total.series}</h2>
          <div className="mcases">{res.series.map((s) => <SeriesCard key={s.slug} s={s} onOpen={openSeries} onCreator={onOpenCreator} />)}</div>
        </section>
      )}
      {res && res.cases.length > 0 && (
        <section className="xsec">
          {!onlyCases ? <h2 className="xsec-h">{t("Cases")} · {res.total.cases}</h2> : plain && reco.length > 0 ? <h2 className="reco-all">{t("All drops")}</h2> : null}
          <div className="mcases">
            {res.cases.map((c, i) => (
              <Fragment key={c.slug}>
                <CaseCard c={c} badge={badge(c)} onOpen={onOpenCase} onCreator={onOpenCreator} onCollection={onOpenCollection} />
                {adSlots.has(i) && <AdStrip n={[...adSlots].indexOf(i)} />}
              </Fragment>
            ))}
          </div>
          {res.total.cases > res.cases.length && <p className="note xmore">{t("Showing {n} of {total}: refine the search to see the others.", { n: res.cases.length, total: res.total.cases })}</p>}
        </section>
      )}
      {res === null && !error && <p className="section note">{t("Loading…")}</p>}

      {sheet && <FilterSheet f={f} set={set} mode={mode} results={total} onReset={reset} onClose={() => setSheet(false)} />}
    </div>
  );
}

function CreatorRow({ c, onOpen }: { c: CreatorSummary; onOpen: (handle: string) => void }) {
  const t = useT();
  return (
    <button type="button" className="xcreator" onClick={() => onOpen(c.handle)}>
      <span className="avatar sm">{c.displayName.slice(0, 2).toUpperCase()}</span>
      <span className="xcreator-t">
        <b>{c.displayName}{c.verified && <i className="vbadge" title={t("Identity verified")}>✓</i>}</b>
        <small>@{c.handle} · {t.plural(c.seriesCount, "{n} series")}</small>
      </span>
      <svg className="xcreator-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
    </button>
  );
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function SeriesCard({ s, onOpen, onCreator }: { s: SeriesHit; onOpen: (s: SeriesHit) => void; onCreator: (handle: string) => void }) {
  const t = useT();
  const k = s.collection;
  const badge = k.complete ? t("Complete · {owned}/{total}", { owned: k.owned, total: k.total }) : k.owned > 0 ? t("Continue · {owned}/{total}", { owned: k.owned, total: k.total }) : undefined;
  return (
    <article className="mcase series">
      <button className="mcase-cover" onClick={() => onOpen(s)} aria-label={t("See the cases of {name}", { name: s.title })}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {s.coverUrl ? <img src={s.coverUrl} alt="" /> : <Pack title={s.title} still />}
        {badge && <span className="mcase-badge">{badge}</span>}
      </button>
      <div className="mcase-body">
        {badge && <span className="mcase-tag">{badge}</span>}
        <h3><button className="mcase-name" onClick={() => onOpen(s)}>{s.title}</button></h3>
        <p className="mcase-meta">
          <span>{t.plural(s.photoCount, { one: "{n} photo", other: "{n} photos" })}<span className="mcase-dot"> · {t.plural(s.caseCount, { one: "{n} case", other: "{n} cases" })}</span></span>
          <span className="mcase-by"><span className="mcase-by-w">{t("by")} </span><button className="mcase-creator" onClick={() => onCreator(s.creator.handle)}>{s.creator.displayName}</button></span>
        </p>
        <p className="mcase-prices"><Price text={(price) => t("from {price} per case", { price })} cents={s.fromPriceCents} /></p>
        <button className="btn btn-outline btn-sm mcase-cta" onClick={() => onOpen(s)}>{t.plural(s.caseCount, { one: "See the case", other: "See its cases" })}</button>
      </div>
    </article>
  );
}
