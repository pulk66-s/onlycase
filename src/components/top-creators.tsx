"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import type { TopPeriod, TopTab } from "@/lib/top-creators";
import { Sheet, useDesktop } from "./collection";
import { api } from "./types";

/*
 * « Top créateurs » (Explorer › Top on a phone, the side menu on a computer): three rankings of the creators on what members
 * do (collections completed, favourites, collectors), never on what they spend. No progression arrows and no star on a
 * creator. The data comes ranked from `GET /api/top-creators` (src/server/top-creators.ts).
 */

type Row = { rank: number; handle: string; displayName: string; initials: string; value: number; seriesCount: number; joinedDaysAgo: number };
type Other = { handle: string; displayName: string; initials: string; seriesCount: number; isNew: boolean };
type TopAnswer = {
  tab: TopTab; period: TopPeriod; computedAt: string; refreshHour: number; minFans: number; newCreatorDays: number;
  lowData: boolean; ranked: Row[]; discover: Other[];
};

export const TrophyIcon = () => (
  <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4" /></svg>
);

const TABS: TopTab[] = ["collected", "liked", "new"];
const PERIODS: TopPeriod[] = ["7d", "30d", "all"];

/** The tab and period kept while the member opens a creator and comes back. */
let kept: { tab: TopTab; period: TopPeriod } = { tab: "collected", period: "30d" };

function useLabels() {
  const t = useT();
  return {
    tab: { collected: t("Most collected"), liked: t("Crushes"), new: t("New talents") } as Record<TopTab, string>,
    tabShort: { collected: t("Collected"), liked: t("Crushes"), new: t("New talents") } as Record<TopTab, string>,
    period: { "7d": t("7 days"), "30d": t("30 days"), all: t("All time") } as Record<TopPeriod, string>,
    periodShort: { "7d": t("7 d"), "30d": t("30 d"), all: t("All time") } as Record<TopPeriod, string>,
    head: { collected: t("Completed collections"), liked: t("Fans who starred"), new: t("Collectors") } as Record<TopTab, string>,
    unit: (tab: TopTab, n: number) => ({
      collected: n > 1 ? t("completed collections") : t("completed collection"),
      liked: n > 1 ? t("fans who starred") : t("fan who starred"),
      new: n > 1 ? t("collectors") : t("collector"),
    })[tab],
    explain: {
      collected: t("Collections completed by fans, once per fan and per series."),
      liked: t("Distinct members who starred at least one of the creator's cases."),
      new: t("Creators who joined less than 90 days ago, ranked by distinct collectors."),
    } as Record<TopTab, string>,
    series: (n: number) => (n > 1 ? t("{n} series on sale", { n }) : t("1 series on sale")),
    joined: (n: number) => (n === 0 ? t("joined today") : t.plural(n, { one: "joined 1 day ago", other: "joined {n} days ago" })),
    listLabel: (tab: TopTab, period: TopPeriod, list: string) => ({
      "7d": t("{list}, over 7 days", { list }), "30d": t("{list}, over 30 days", { list }), all: t("{list}, since the launch", { list }),
    })[period],
  };
}

export function TopCreators({ tabs, onOpenCreator, onShowAll }: {
  /** Explorer's « Tout | Favoris | Top » selector (phone). */
  tabs: ReactNode; onOpenCreator: (handle: string) => void; onShowAll: () => void;
}) {
  const t = useT();
  const l = useLabels();
  const [tab, setTab] = useState<TopTab>(kept.tab);
  const [period, setPeriod] = useState<TopPeriod>(kept.period);
  const [answer, setAnswer] = useState<TopAnswer | null>(null);
  const [error, setError] = useState("");
  const [how, setHow] = useState(false);
  useEffect(() => { kept = { tab, period }; }, [tab, period]);
  useEffect(() => {
    let live = true;
    api<TopAnswer>(`/api/top-creators?tab=${tab}&period=${period}`)
      .then((r) => { if (live) { setAnswer(r); setError(""); } })
      .catch((e) => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [tab, period]);
  const res = answer && answer.tab === tab && answer.period === period ? answer : null;

  /** Tabs: ← → (wrapping), Home and End move to another tab and focus it. */
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.indexOf(tab);
    const next = { ArrowRight: (i + 1) % TABS.length, ArrowLeft: (i + TABS.length - 1) % TABS.length, Home: 0, End: TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setTab(TABS[next]);
    document.getElementById(`ttop-tab-${TABS[next]}`)?.focus();
  };

  const howLink = (
    <button type="button" className="ttop-how" aria-expanded={how} onClick={() => setHow((x) => !x)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6M12 17h.01" /></svg>
      {t("How is it calculated?")}
    </button>
  );

  return (
    <div className="explore ttop">
      <h1 className="xtitle mobile-only">{t("Explore")}</h1>
      <div className="xhead mobile-only"><div className="xhead-mob">{tabs}</div></div>
      <div className="ttop-intro desktop-only">
        <p>{t("Ranked by what the community does, never by what it spends.")}</p>
        <HowPopover open={how} onClose={() => setHow(false)} tab={tab} minFans={res?.minFans ?? 3} anchor={howLink} />
      </div>

      <div className="ttop-bar">
        <div className="ttop-tabs" role="tablist" aria-label={t("Ranking")} onKeyDown={onTabKey}>
          {TABS.map((k) => (
            <button key={k} id={`ttop-tab-${k}`} type="button" role="tab" aria-selected={tab === k} aria-controls="ttop-panel" tabIndex={tab === k ? 0 : -1}
              className={tab === k ? "on" : undefined} onClick={() => setTab(k)}>
              <span className="desktop-only">{l.tab[k]}</span><span className="mobile-only">{l.tabShort[k]}</span>
            </button>
          ))}
        </div>
        <div className="ttop-periods">
          <div className="ttop-seg" role="group" aria-label={t("Period")}>
            {PERIODS.map((p) => (
              <button key={p} type="button" aria-pressed={period === p} className={period === p ? "on" : undefined} onClick={() => setPeriod(p)}>
                <span className="desktop-only">{l.period[p]}</span><span className="mobile-only">{l.periodShort[p]}</span>
              </button>
            ))}
          </div>
          <span className="mobile-only">{howLink}</span>
        </div>
      </div>

      <div role="tabpanel" id="ttop-panel" aria-labelledby={`ttop-tab-${tab}`}>
        {error && <p className="auth-msg error">{error}</p>}
        {!res && !error && <p className="section note">{t("Loading…")}</p>}
        {res && (
          <>
            {res.ranked.length > 0 && <Ranking res={res} podium={!res.lowData} onOpen={onOpenCreator} />}
            {res.lowData ? (
              <LowData res={res} onPeriod={setPeriod} onShowAll={onShowAll} onOpen={onOpenCreator} />
            ) : (
              <p className="ttop-foot">{l.explain[tab]} <Updated res={res} /></p>
            )}
          </>
        )}
      </div>
      {how && <HowSheet tab={tab} minFans={res?.minFans ?? 3} onClose={() => setHow(false)} />}
    </div>
  );
}

function Updated({ res }: { res: TopAnswer }) {
  const t = useT();
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(res.computedAt));
  return <>{t("Updated every day at 6 am (last update: {date}).", { date })}</>;
}

const Avatar = ({ initials }: { initials: string }) => <span className="ttop-av" aria-hidden="true">{initials}</span>;
const Chevron = () => <svg className="xcreator-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>;

function Ranking({ res, podium, onOpen }: { res: TopAnswer; podium: boolean; onOpen: (handle: string) => void }) {
  const t = useT();
  const l = useLabels();
  return (
    <section className="ttop-list">
      <div className="ttop-row ttop-headrow desktop-only" aria-hidden="true">
        <span>{t("Rank")}</span><span>{t("Creator")}</span><span className="ttop-num">{l.head[res.tab]}</span><span />
      </div>
      <ol aria-label={l.listLabel(res.tab, res.period, l.tab[res.tab])}>
        {res.ranked.map((r) => (
          <li key={r.handle} className={`ttop-row${podium && r.rank <= 3 ? " top3" : ""}`}>
            <span className="ttop-rank">{r.rank}</span>
            <span className="ttop-who">
              <Avatar initials={r.initials} />
              <span className="ttop-name">
                <b>{r.displayName}</b>
                <small className="desktop-only">@{r.handle} · {res.tab === "new" ? l.joined(r.joinedDaysAgo) : l.series(r.seriesCount)}</small>
                <small className="mobile-only"><b>{r.value}</b> {l.unit(res.tab, r.value)}</small>
              </span>
            </span>
            <span className="ttop-num desktop-only"><b>{r.value}</b> <small>{l.unit(res.tab, r.value)}</small></span>
            <button type="button" className="ttop-go" onClick={() => onOpen(r.handle)} aria-label={t("See the creator {name}", { name: r.displayName })}>
              <span className="desktop-only">{t("See the creator")}</span><span className="mobile-only"><Chevron /></span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

function LowData({ res, onPeriod, onShowAll, onOpen }: { res: TopAnswer; onPeriod: (p: TopPeriod) => void; onShowAll: () => void; onOpen: (handle: string) => void }) {
  const t = useT();
  const l = useLabels();
  const n = res.ranked.length, min = res.minFans;
  const period = { "7d": t("Over 7 days"), "30d": t("Over 30 days"), all: t("Since the launch") }[res.period];
  const what = { collected: t("who completed one of their collections"), liked: t("who starred one of their cases"), new: t("who collect their photos") }[res.tab];
  const text = n === 0 ? t("{period}, no creator has {min} fans {what} yet.", { period, min, what })
    : t.plural(n, { one: "{period}, only 1 creator has at least {min} fans {what}.", other: "{period}, only {n} creators have at least {min} fans {what}." }, { period, min, what });
  const wider: TopPeriod | null = res.period === "7d" ? "30d" : res.period === "30d" ? "all" : null;
  return (
    <>
      <div className="ttop-low">
        <div className="ttop-low-t">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h16M7 16v-4M12 16V8M17 16v-6" /></svg>
          <span><b>{t("Not enough activity yet for a real ranking")}</b><small>{text} {t("The Top will fill up during the beta.")}</small></span>
        </div>
        <div className="ttop-low-b">
          {wider && <button type="button" className="btn btn-outline strong" onClick={() => onPeriod(wider)}>{wider === "30d" ? t("See over 30 days") : t("See all time")}</button>}
          <button type="button" className="btn btn-outline" onClick={onShowAll}>{t("All the creators")}</button>
        </div>
      </div>
      <section className="ttop-disc">
        <div className="ttop-disc-h"><h2>{t("To discover")}</h2><span>{t("Alphabetical order, no ranking")}</span></div>
        {res.discover.length === 0 ? <p className="note">{t("No creator to discover yet.")}</p> : (
          <ul>
            {res.discover.map((o) => (
              <li key={o.handle}>
                <button type="button" onClick={() => onOpen(o.handle)}>
                  <Avatar initials={o.initials} />
                  <span className="ttop-name"><b>{o.displayName}</b><small>{l.series(o.seriesCount)}{o.isNew && <> · {t("new creator")}</>}</small></span>
                  <span className="ttop-disc-go">{t("See the creator")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

const No = () => <svg className="ttop-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>;
const Yes = () => <svg className="ttop-v" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;

/** The criteria, what never counts and the common rules (the same text in the sheet and the popover). */
function HowBody({ tab, minFans }: { tab: TopTab; minFans: number }) {
  const t = useT();
  const l = useLabels();
  const criteria: [TopTab, string][] = [
    ["collected", t("Number of collections completed by the creator's fans. A completed series counts once per fan.")],
    ["liked", t("Number of members who starred at least one of the creator's cases (★).")],
    ["new", t("Creators who joined less than 90 days ago, ranked by number of distinct collectors.")],
  ];
  return (
    <div className="ttop-howb">
      <p>{t("The Top ranks creators only on what members do. Each tab follows a single criterion, over the period you pick (7 days, 30 days or all time).")}</p>
      <div className="ttop-crit">
        {criteria.map(([k, text]) => (
          <div key={k} className={k === tab ? "on" : undefined}>
            <span><b>{l.tab[k]}</b>{k === tab && <em>{t("Tab shown")}</em>}</span>
            <small>{text}</small>
          </div>
        ))}
      </div>
      <h3>{t("What never counts")}</h3>
      <p className="ttop-lead">{t("We count people, never money:")}</p>
      <ul>
        <li><No />{t("neither the amount spent nor the number of cases bought;")}</li>
        <li><No />{t("neither shards nor paid subscriptions;")}</li>
        <li><No />{t("no creator pays to be ranked or featured.")}</li>
      </ul>
      <h3>{t("Common rules")}</h3>
      <ul>
        <li><Yes />{t("At least {min} distinct fans to appear.", { min: minFans })}</li>
        <li><Yes />{t("The creator's own account and the OnlyCase team's accounts don't count.")}</li>
        <li><Yes />{t("Ties: alphabetical order. Updated every day at 6 am.")}</li>
      </ul>
    </div>
  );
}

/** Phone: a sheet. */
function HowSheet({ tab, minFans, onClose }: { tab: TopTab; minFans: number; onClose: () => void }) {
  const t = useT();
  const desktop = useDesktop();
  if (desktop) return null;
  return (
    <Sheet label={t("How is it calculated?")} onClose={onClose}>
      <HowBody tab={tab} minFans={minFans} />
      <button type="button" className="btn ttop-ok" onClick={onClose}>{t("I understand")}</button>
    </Sheet>
  );
}

/** Computer: a popover under the link; Escape or a click outside closes it. */
function HowPopover({ open, onClose, tab, minFans, anchor }: { open: boolean; onClose: () => void; tab: TopTab; minFans: number; anchor: ReactNode }) {
  const t = useT();
  const desktop = useDesktop();
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  const show = open && desktop;
  useEffect(() => {
    if (!show) return;
    // Focus moves into the panel, Tab cycles inside it, and it goes back to the link when the panel closes.
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const out = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close.current(); };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") { close.current(); return; }
      if (e.key !== "Tab" || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])")];
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (e.shiftKey && (at === first || at === panel.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (at === last || !panel.current.contains(at))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("mousedown", out);
    window.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", out); window.removeEventListener("keydown", key); before?.focus?.(); };
  }, [show]);
  return (
    <div className="xpop ttop-pop" ref={ref}>
      {anchor}
      {show && (
        <div ref={panel} tabIndex={-1} className="xpop-panel ttop-pop-panel" role="dialog" aria-modal="true" aria-label={t("How is it calculated?")}>
          <div className="sheet-h"><h2>{t("How is it calculated?")}</h2>
            <button type="button" className="sheet-x" onClick={onClose} aria-label={t("Close")}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
          </div>
          <HowBody tab={tab} minFans={minFans} />
        </div>
      )}
    </div>
  );
}
