"use client";

import Link from "next/link";
import { Fragment, startTransition, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { invalidateCases, loadCase } from "./case-cache";
import { CollectionsTab, useDesktop, type BuyHow } from "./collection";
import { CombatView } from "./combat";
import { ExploreView } from "./explore";
import { FavButton, FavouriteToast, loadFavourites, StarIcon, useFavourites } from "./favourites";
import { TrophyIcon } from "./top-creators";
import { Footer } from "./footer";
import { Frozen } from "./frozen";
import { AdminView } from "./admin";
import { DevSwitcher } from "./dev-switcher";
import { MessageBubble, MessagesView } from "./messages";
import { setSoundEnabled, unlockAudio } from "./fx";
import { FeedbackDialog } from "./feedback";
import { HelpView } from "./help";
import { BetaHub, type BetaSection } from "./beta";
import { PointsMenu, refreshQuests, useQuestBoard } from "./quests";
import { useFlags } from "./flags";
import { Pack } from "./pack";
import { NoticeLink, ReportDialog } from "./report";
import { ProfileView } from "./profile";
import { Stage, type Job } from "./stage";
import { PurchaseConsent, type BuyLimits } from "./case-buy";
import { MARK } from "./marks";
import type { OpeningFx } from "@/lib/opening-fx";
import { isFreePlan } from "@/lib/creator-rules";
import { FOIL_CHANCE } from "@/lib/draw/foil";
import { StudioView } from "./studio";
import { AdLayout, AdsProvider } from "./ads";
import { activePlanIds, casesLabel, everyLabel, PlanList, planTerms, SUBSCRIPTIONS_ANCHOR, useMySubscriptions } from "./subscriptions";
import { ThemeMenu } from "./theme-picker";
import { CaseTip, CollectionTip, DuplicateTip, ExploreTip, TipsProvider, useTips, useTipsState, WelcomeTip } from "./tips";
import { TIP_HELP, tipToShow, type TipId, type TipsAction, type TipSurface } from "@/lib/tips";
import { duplicateTip } from "@/lib/draw/duplicates";
import { TradesView } from "./trades";
import { useLocale, useT } from "@/i18n/provider";
import {
  api, eur, PITY_DISABLED, pct, randomClientSeed,
  type BuyCase, type CaseCollection, type CaseData, type Collection, type CraftCase, type Fairness, type OpenResult, type PlanOffer, type PublicStats,
} from "./types";

type Tab = "explore" | "collection" | "combat" | "trades" | "messages" | "studio" | "fairness" | "profile" | "admin" | "beta" | "help";
/** Separator of a tab's shorter label in the mobile tab bar (`"Trades|tab"`), for a language whose word does not fit there. */
const TAB_SUFFIX = "|tab";

const NAV: { key: Tab; label: string; icon: string }[] = [
  { key: "explore", label: "Explore", icon: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" },
  { key: "collection", label: "Collection", icon: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" },
  { key: "trades", label: "Trades", icon: "M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" },
  { key: "messages", label: "Messages", icon: "M4 5h16v11H9l-5 4zM8 9h8M8 12h5" },
  { key: "studio", label: "Studio", icon: "M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z" },
  { key: "fairness", label: "Fairness", icon: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4" },
  { key: "profile", label: "Profile", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7" },
];
/** Shown while the beta space has something to offer (feedback, feature board or beta score). */
const BETA_NAV = { key: "beta" as const, label: "Beta", icon: "M8 4h8v6a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 14v4M8 21h8M9 18h6" };
/** Shown to moderators only. */
const ADMIN_NAV = { key: "admin" as const, label: "Moderation", icon: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM12 8v5M12 16v.5" };

/** Replaces the MARK in a translated sentence with a node. */
function withNode(s: string, node: ReactNode) {
  return s.split(MARK).flatMap((part, i) => (i === 0 ? [part] : [<Fragment key={i}>{node}</Fragment>, part]));
}
/** Renders the segments wrapped between two MARKs in bold. */
function boldMarked(s: string) {
  return s.split(MARK).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));
}

/** `fx`: the creator's opening effects of the drop being opened. */
type JobSeries = { title: string; total: number; owned: number; fx?: OpeningFx | null };
/** A crafted opening can belong to a case other than the page being viewed: no pity hint is shown for it. */
const NO_PITY = { softStart: PITY_DISABLED - 2, softStep: 0, hard: PITY_DISABLED, rareEvery: PITY_DISABLED };

/** What the buyer may still spend this week on the case `d` (its draw page data carries their limit). */
const remainingOf = (d: CaseData | null) => (d?.me && d.me.weeklySpendLimitCents != null ? d.me.weeklySpendLimitCents - d.me.weeklySpentCents : Infinity);
const priceOf = (d: CaseData | null, q: 1 | 10) => (q === 10 ? d?.case.bundlePriceCents : d?.case.priceCents) ?? 0;
/** The purchase checks shown before asking the server (which checks them all again): on sale, not self-excluded, within the limit. */
const canBuyOf = (d: CaseData | null, q: 1 | 10) => !!d?.case.active && !d.me?.selfExcludedUntil && priceOf(d, q) <= remainingOf(d);
/** A ×10 purchase waiting for confirmation: what to run, and what the dialog shows. */
type ConfirmTen = { run: () => void; priceCents: number; title: string };

export function App({ onLogout }: { onLogout: () => void }) {
  const t = useT();
  /** A tab's label in the mobile tab bar: its `<label>|tab` entry when the language has one, else its usual label. */
  const tabLabel = (label: string) => {
    const short = t(label + TAB_SUFFIX);
    return short === label + TAB_SUFFIX ? t(label) : short;
  };
  const [tab, setTab] = useState<Tab>("explore");
  const [caseSlug, setCaseSlug] = useState<string | null>(null);
  const [creatorHandle, setCreatorHandle] = useState<string | null>(null);
  /** Explorer's tab: everything on sale, the member's favourites or « Top créateurs » (both also reached from the side menu). */
  const [exploreMode, setExploreMode] = useState<"all" | "favourites" | "top">("all");
  const favourites = useFavourites();
  useEffect(() => { void loadFavourites(); }, []);
  const [chatId, setChatId] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [data, setData] = useState<CaseData | null>(null);
  const [coll, setColl] = useState<CaseCollection | null>(null);
  const [fair, setFair] = useState<Fairness | null>(null);
  const [stats, setStats] = useState<PublicStats | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  /** ×10 purchases ask for a confirmation first; holds the action to run once confirmed. */
  const [confirmTen, setConfirmTen] = useState<ConfirmTen | null>(null);
  /** The case of the paid opening on stage (bought from its page or from the collection): "buy again" buys it. */
  const [jobCase, setJobCase] = useState<CaseData | null>(null);
  const [jobSeries, setJobSeries] = useState<JobSeries>({ title: "", total: 0, owned: 0 });
  const [msg, setMsg] = useState<string | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [betaSection, setBetaSection] = useState<BetaSection>("quests");
  const [featureFocus, setFeatureFocus] = useState<string | null>(null);
  const [sound, setSound] = useState(true);
  const [collVersion, setCollVersion] = useState(0);
  /** Subscription offer waiting for the member's confirmation. */
  const [confirmPlan, setConfirmPlan] = useState<PlanOffer | null>(null);
  const [subsVersion, setSubsVersion] = useState(0);
  const mySubs = useMySubscriptions(subsVersion);
  const subscribedPlans = useMemo(() => activePlanIds(mySubs), [mySubs]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const toTop = () => { window.scrollTo({ top: 0 }); scrollRef.current?.scrollTo({ top: 0 }); };
  const [me, setMe] = useState<{ username: string; email: string; role: string; withdrawalWaived: boolean } | null>(null);
  const [waiverGate, setWaiverGate] = useState<(() => void) | null>(null);
  const [waiverTicked, setWaiverTicked] = useState(false);
  /** Self-exclusion and weekly limit left, for the buy buttons outside a case page (the collection). */
  const [limits, setLimits] = useState<BuyLimits | null>(null);
  /** Onboarding tips of the account (read with the profile), and the shards of a first duplicate waiting for its tip. */
  const tipsStore = useTipsState();
  const beginTipsLoad = tipsStore.beginLoad;
  const [dupShards, setDupShards] = useState<{ shards: number; onDecraft: boolean } | null>(null);
  /** Help page to open on the help tab (« Learn more → » of a tip). */
  const [helpTopic, setHelpTopic] = useState<string | null>(null);
  const readMe = useCallback((withProfile: boolean) => {
    const loadTips = withProfile ? beginTipsLoad() : null;
    fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m) => {
      if (!m) return;
      if (withProfile) { setMe({ username: m.username, email: m.email, role: m.role, withdrawalWaived: m.withdrawalWaived }); loadTips?.(m); }
      setLimits({ selfExcludedUntil: m.selfExcludedUntil, remainingCents: m.weeklySpendLimitCents != null ? m.weeklySpendLimitCents - m.weeklySpentCents : Infinity });
    }).catch(() => {});
  }, [beginTipsLoad]);
  useEffect(() => { readMe(true); }, [readMe]);
  /** An opening gave duplicates: their tip shows once the opening screen is closed (never during the reveal). */
  const noteOpening = useCallback((r: OpenResult) => {
    const tip = duplicateTip(r.openings);
    if (tip) setDupShards((s) => s ?? tip);
  }, []);
  /** A purchase from the collection is starting (its case is being read): no second one meanwhile, from any row. */
  const buyingRef = useRef(false);
  const [buying, setBuying] = useState(false);
  /** Id of the opening on stage: a late refresh of an earlier one must not overwrite its case. */
  const jobIdRef = useRef<string | null>(null);
  /** Current tab and opening, read after an await (state captured before it would be stale). */
  const tabRef = useRef(tab);
  const jobRef = useRef(job);
  useEffect(() => { tabRef.current = tab; jobRef.current = job; }, [tab, job]);

  useEffect(() => {
    queueMicrotask(() => { try { setSound(localStorage.getItem("oc-sound") !== "0"); } catch { /* ignored */ } });
  }, []);
  useEffect(() => { setSoundEnabled(sound); }, [sound]);
  // Moderation emails link to a tab of the panel (#admin=feedback, #admin=reports…).
  const [adminSection, setAdminSection] = useState<string | null>(null);
  // Links to the help guide (#help), the beta space (#beta), straight to its quest tree (#quests) or its feature board (#features, from the feature request emails).
  useEffect(() => {
    const hash = window.location.hash;
    if (hash === "#help") {
      queueMicrotask(() => { setHelpTopic(null); setTab("help"); });
      history.replaceState(null, "", window.location.pathname + window.location.search);
      return;
    }
    // Back from the age verification page of the age provider (it may append its own query parameters).
    if (hash.startsWith("#age")) {
      queueMicrotask(() => setTab("profile"));
      history.replaceState(null, "", window.location.pathname);
      return;
    }
    // Back from the identity verification page of the KYC provider (it may append its own query parameters).
    if (hash.startsWith("#studio")) {
      queueMicrotask(() => setTab("studio"));
      history.replaceState(null, "", window.location.pathname);
      return;
    }
    const admin = /^#admin=([a-z]+)$/.exec(hash)?.[1];
    if (admin) {
      queueMicrotask(() => { setAdminSection(admin); setTab("admin"); });
      history.replaceState(null, "", window.location.pathname + window.location.search);
      return;
    }
    // From a creator's public web page (/creators/<handle>): open their profile in the app.
    const creator = /^#creator=([a-z0-9_]{3,24})$/.exec(hash)?.[1];
    if (creator) {
      queueMicrotask(() => { setCreatorHandle(creator); setCaseSlug(null); setTab("explore"); });
      history.replaceState(null, "", window.location.pathname + window.location.search);
      return;
    }
    // From a follower email (#feature=<id>): the feature board, with that request open.
    const feature = /^#feature=([a-z0-9]{1,64})$/.exec(hash)?.[1];
    if (feature) {
      queueMicrotask(() => { setFeatureFocus(feature); setBetaSection("features"); setTab("beta"); });
      history.replaceState(null, "", window.location.pathname + window.location.search);
      return;
    }
    if (hash !== "#features" && hash !== "#beta" && hash !== "#quests") return;
    queueMicrotask(() => { setBetaSection(hash === "#features" ? "features" : hash === "#quests" ? "tree" : "report"); setTab("beta"); });
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }, []);
  const toggleSound = () => {
    setSound((s) => { try { localStorage.setItem("oc-sound", s ? "0" : "1"); } catch { /* ignored */ } return !s; });
  };

  const refreshUnread = useCallback(() => {
    fetch("/api/messages/unread").then((r) => (r.ok ? r.json() : null)).then((r) => r && setUnread(r.unread)).catch(() => {});
  }, []);
  useEffect(() => {
    queueMicrotask(refreshUnread);
    const iv = setInterval(refreshUnread, 15000);
    return () => clearInterval(iv);
  }, [refreshUnread]);
  /** Trade offers waiting for my answer (navigation badge), refreshed with the message count. */
  const [tradeOffers, setTradeOffers] = useState(0);
  const refreshTrades = useCallback(() => {
    fetch("/api/trades/pending").then((r) => (r.ok ? r.json() : null)).then((r) => r && setTradeOffers(r.pending)).catch(() => {});
  }, []);
  useEffect(() => {
    queueMicrotask(refreshTrades);
    const iv = setInterval(refreshTrades, 30000);
    return () => clearInterval(iv);
  }, [refreshTrades]);
  const toast = useCallback((m: string) => { setMsg(m); setTimeout(() => setMsg(null), 3200); }, []);
  async function openChat(handle: string) {
    try {
      const r = await api<{ id: string }>("/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ creator: handle }) });
      setChatId(r.id); setTab("messages"); toTop();
    } catch (e) { toast((e as Error).message); }
  }
  /** Draw page: a single request (the collection summary is included). `fresh` bypasses the cache. */
  /** `background`: a low-priority render (a transition), for refreshes made while an opening plays. */
  const refreshCase = useCallback(async (fresh = false, background = false) => {
    if (!caseSlug) { setData(null); setColl(null); return; }
    try {
      const d = await loadCase(caseSlug, fresh);
      const apply = () => { setData(d); setColl(d.collection); };
      if (background) startTransition(apply); else apply();
    } catch (e) { toast((e as Error).message); }
  }, [toast, caseSlug]);
  useEffect(() => { queueMicrotask(() => void refreshCase()); }, [refreshCase]);

  /** Fairness: loaded only when the tab is opened (and after a seed rotation). */
  const refreshFair = useCallback(async () => {
    try {
      const [f, s] = await Promise.all([
        api<Fairness>("/api/fairness"),
        caseSlug ? api<PublicStats>(`/api/cases/${caseSlug}/stats`) : Promise.resolve(null),
      ]);
      setFair(f); setStats(s);
    } catch (e) { toast((e as Error).message); }
  }, [toast, caseSlug]);
  useEffect(() => { if (tab === "fairness") queueMicrotask(() => void refreshFair()); }, [tab, refreshFair]);
  const refreshAfterChange = useCallback(async (background = false) => { invalidateCases(); await refreshCase(true, background); }, [refreshCase]);

  const remaining = remainingOf(data);
  const price = (q: 1 | 10) => priceOf(data, q);
  const canBuy = (q: 1 | 10) => canBuyOf(data, q);

  /** Pays and opens `q` cases of `d`, whichever page it was bought from. */
  function start(d: CaseData, q: 1 | 10, seriesInfo: JobSeries) {
    const slug = d.case.slug;
    unlockAudio();
    setJobSeries(seriesInfo);
    setJobCase(d);
    const idem = crypto.randomUUID();
    const open = () => api<OpenResult>(`/api/cases/${slug}/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: JSON.stringify({ quantity: q }),
    });
    // After a rotation, the client seed is picked here, by the browser, once the new hash is published.
    const promise = open().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return open();
    });
    const id = crypto.randomUUID();
    jobIdRef.current = id;
    // refreshes limit, shards and pity behind the opening screen (the page's case, and the case on stage for "buy again")
    // Low-priority renders (transitions): React splits them into short slices between the animation's frames.
    promise.then((r) => {
      startTransition(() => { noteOpening(r); setCollVersion((v) => v + 1); });
      return refreshAfterChange(true).then(() => loadCase(slug))
        .then((fresh) => { if (jobIdRef.current === id) startTransition(() => setJobCase(fresh)); }).catch(() => {});
    }, () => {});
    setJob({ kind: "open", id, quantity: q, promise });
  }
  /** Before the first paid opening, the user must tick the immediate-delivery / waiver-of-withdrawal box (L.221-28 13°). */
  function withWaiver(run: () => void) {
    if (!me || me.withdrawalWaived) run(); else { setWaiverTicked(false); setWaiverGate(() => run); }
  }
  async function confirmWaiver() {
    const run = waiverGate;
    try {
      await api("/api/me/withdrawal-waiver", { method: "POST" });
      setMe((m) => m && { ...m, withdrawalWaived: true });
      setWaiverGate(null);
      run?.();
    } catch (e) { toast((e as Error).message); }
  }
  /**
   * Buys `q` cases of `d`; `progress`: the buyer's collection of its series before the opening (shown on the stage).
   * `confirmed`: the member already confirmed this purchase (the phone's confirmation step of the collection), so no
   * second ×10 dialog; `waived`: they just waived their right of withdrawal in that step.
   */
  function buy(d: CaseData, q: 1 | 10, progress: { total: number; owned: number }, how: { confirmed?: boolean; waived?: boolean } = {}) {
    const go = () => {
      if (q === 10 && !how.confirmed && d.case.active && canBuyOf(d, 10)) { setConfirmTen({ run: () => doBuy(d, 10, progress), priceCents: priceOf(d, 10), title: d.series.title }); return; }
      doBuy(d, q, progress);
    };
    if (how.waived) go(); else withWaiver(go);
  }
  function doBuy(d: CaseData, q: 1 | 10, progress: { total: number; owned: number }) {
    if (!canBuyOf(d, q)) { toast(d.me?.selfExcludedUntil ? t("You are self-excluded: purchases are unavailable.") : d.case.active ? t("Weekly spending limit reached.") : t("This drop is no longer on sale.")); return; }
    start(d, q, { title: d.series.title, total: progress.total, owned: progress.owned, fx: d.case.openingFx });
  }
  /** The draw page's buttons: its case. */
  function buyHere(q: 1 | 10) {
    if (buyingRef.current) return;
    if (data && coll) buy(data, q, coll);
  }
  /**
   * From the collection: reads the case's draw page fresh (limits, pity, odds), then the same purchase as on that page.
   * A price that changed since the collection was shown stops it: the member sees the new price first.
   * Invariant: `buyingRef` covers the loadCase phase only (every purchase entry point checks it); once `buy` runs, the
   * waiver, the ×10 confirmation or the opening (full-screen, all set synchronously) take over, so the lock is released.
   * `how` (phone): the member confirmed in the collection's confirmation step, where they may also have ticked the
   * waiver box (recorded here, before the purchase, like the waiver dialog does).
   */
  async function buyFromCollection(c: Collection, k: BuyCase, q: 1 | 10, how: BuyHow = {}) {
    if (buyingRef.current) return;
    buyingRef.current = true;
    setBuying(true);
    try {
      const d = await loadCase(k.slug, true);
      // The member left the collection, or an opening is already on screen: buy nothing.
      if (tabRef.current !== "collection" || jobRef.current) return;
      if (d.case.priceCents !== k.priceCents || d.case.bundlePriceCents !== k.bundlePriceCents) {
        toast(t("This case's price has changed: check the new price before buying."));
        setCollVersion((v) => v + 1);
        return;
      }
      let waived = false;
      if (how.waiver && me && !me.withdrawalWaived) {
        await api("/api/me/withdrawal-waiver", { method: "POST" });
        setMe((m) => m && { ...m, withdrawalWaived: true });
        waived = true;
        // Read again after that await: the member may have left the collection, or an opening started meanwhile.
        if (tabRef.current !== "collection" || jobRef.current) return;
      }
      buy(d, q, c, { confirmed: how.confirmed, waived });
    } catch (e) {
      toast((e as Error).message);
    } finally {
      buyingRef.current = false;
      setBuying(false);
    }
  }
  async function closeStage() { setJob(null); setCollVersion((v) => v + 1); await refreshAfterChange(); }
  function again(q: 1 | 10) {
    const d = jobCase;
    if (!d) return;
    if (q === 10 && canBuyOf(d, 10)) { setConfirmTen({ run: () => void doAgain(d, 10), priceCents: priceOf(d, 10), title: d.series.title }); return; }
    void doAgain(d, q);
  }
  async function doAgain(prev: CaseData, q: 1 | 10) {
    const d = await loadCase(prev.case.slug, true).catch(() => prev);
    const c = d.collection ?? prev.collection;
    if (c) start(d, q, { title: d.series.title, total: c.total, owned: c.owned, fx: d.case.openingFx });
  }

  /** Crafts a case: spends the collection's shards on a free opening, shown on the same stage as a purchased one. */
  function craft(c: Collection, k: CraftCase) {
    // One opening at a time: a second tap while one is on stage (or a purchase is starting) crafts nothing.
    if (jobRef.current || buyingRef.current) return;
    unlockAudio();
    setJobCase(null);
    setJobSeries({ title: c.series.title, total: c.total, owned: c.owned, fx: k.openingFx });
    const idem = crypto.randomUUID();
    const run = () => api<OpenResult>(`/api/cases/${k.slug}/craft`, { method: "POST", headers: { "Idempotency-Key": idem } });
    const promise = run().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return run();
    });
    promise.then((r) => { noteOpening(r); setCollVersion((v) => v + 1); }, () => {}); // refreshes the shard balance behind the opening screen
    const id = crypto.randomUUID();
    jobIdRef.current = id;
    const j: Job = { kind: "open", id, quantity: 1, promise, free: true };
    jobRef.current = j; // set now, not after the next render, so the guard above holds right away
    setJob(j);
  }
  /** Subscribing is a purchase: same withdrawal waiver first, then an explicit confirmation of the recurring terms. A free plan sells nothing: no waiver. */
  function subscribeTo(p: PlanOffer) {
    if (isFreePlan(p)) setConfirmPlan(p); else withWaiver(() => setConfirmPlan(p));
  }
  async function doSubscribe(p: PlanOffer) {
    setConfirmPlan(null);
    try {
      await api("/api/subscriptions", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ planId: p.id }) });
      toast(t("Subscribed ✓ {cases} ready to open", { cases: casesLabel(t, p.casesPerInterval) }));
      setSubsVersion((v) => v + 1);
      await refreshAfterChange();
    } catch (e) { toast((e as Error).message); }
  }
  /** Opens cases credited by a subscription or a streak reward, on the same stage as a purchase (nothing to pay, so no "buy again"). */
  function openFromSubscription(subscriptionId: string, q: 1 | 10) {
    openCredits(`/api/subscriptions/${subscriptionId}/open`, q);
  }
  function openFromStreak(rewardId: string, q: 1 | 10) {
    openCredits(`/api/streak-rewards/${rewardId}/open`, q);
  }
  /** Referral credits open any drop: this one. */
  function openWithReferral(q: 1 | 10) {
    if (data) openCredits("/api/referrals/open", q, { caseSlug: data.case.slug });
  }
  function openCredits(url: string, q: 1 | 10, extra?: Record<string, string>) {
    if (!data || !coll) return;
    unlockAudio();
    setJobCase(null);
    setJobSeries({ title: data.series.title, total: coll.total, owned: coll.owned });
    const idem = crypto.randomUUID();
    const run = () => api<OpenResult>(url, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": idem }, body: JSON.stringify({ ...extra, quantity: q }),
    });
    const promise = run().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return run();
    });
    promise.then((r) => { startTransition(() => { noteOpening(r); setCollVersion((v) => v + 1); setSubsVersion((v) => v + 1); }); return refreshAfterChange(true); }, () => {});
    const id = crypto.randomUUID();
    jobIdRef.current = id;
    setJob({ kind: "open", id, quantity: q, promise, free: true });
  }

  const openCase = (slug: string) => { setCaseSlug(slug); setCreatorHandle(null); setTab("explore"); toTop(); };
  const openCreator = (handle: string) => { setCreatorHandle(handle); setCaseSlug(null); setTab("explore"); toTop(); };
  const backToList = () => { setCaseSlug(null); setCreatorHandle(null); };

  /** The case behind the opening on stage: the one just bought, else (free openings) the page's case. */
  const stageCase = jobCase ?? data;
  const labels = useMemo(() => ({ one: t("Open again · {price}", { price: eur(priceOf(stageCase, 1)) }), ten: `×10 · ${eur(priceOf(stageCase, 10))}` }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stageCase]);
  const flags = useFlags();
  // Links to the subscriptions (#abonnements: footer, emails) with the flag subscriptionCancellation: the profile, where
  // MySubscriptionsSection scrolls itself into view. Waits for the flag (read after the first render), hence its own effect.
  const legalCancellation = flags.subscriptionCancellation;
  useEffect(() => {
    if (legalCancellation && window.location.hash === `#${SUBSCRIPTIONS_ANCHOR}`) queueMicrotask(() => setTab("profile"));
  }, [legalCancellation]);
  const unavailable = <p className="section note">{t("This feature is temporarily unavailable.")}</p>;
  const betaOpen = flags.feedback || flags.featureRequests || flags.betaScore || me?.role === "ADMIN";
  const questsOn = (flags.betaScore && flags.quests) || me?.role === "ADMIN";
  const quests = useQuestBoard(questsOn);
  const claimable = quests?.claimable ?? 0;
  // Quest progress follows what the member does: re-read after an opening, a trade and on every tab change.
  useEffect(() => { void refreshQuests(); }, [collVersion, tradeOffers, tab]);
  // The collection's buy buttons follow the weekly limit and self-exclusion: re-read on opening the tab and after a purchase.
  useEffect(() => { if (tab === "collection") readMe(false); }, [tab, collVersion, readMe]);
  const navItems = [...NAV, ...(betaOpen ? [BETA_NAV] : []), ...(me?.role === "ADMIN" ? [ADMIN_NAV] : [])].filter((n) => (n.key === "messages" ? flags.messaging : n.key === "studio" ? flags.studio : n.key === "trades" ? flags.trading : true));
  const showBuy = tab === "explore" && !!data && !!caseSlug;
  const pageTitle = { messages: t("Messages"), explore: caseSlug && data ? data.case.name : creatorHandle ? t("Creator") : exploreMode === "top" ? t("Top creators") : t("Explore"), collection: t("My collection"), combat: t("Card combat"), trades: t("Trades"), studio: t("Creator studio"), fairness: t("Fairness & verifiable draws"), profile: t("My profile"), admin: t("Moderation"), beta: t("Beta space"), help: t("Help") }[tab];
  const crumb = tab === "explore" && caseSlug && data ? t("by {name}", { name: data.creator.displayName }) : tab === "explore" && creatorHandle ? `@${creatorHandle}` : null;

  /** Computer: the side menu's slot under « Collection » that holds the member's collections. */
  const [railSlot, setRailSlot] = useState<HTMLElement | null>(null);
  /** The side menu shows the profile as the account row at its bottom. */
  const railItems = navItems.filter((n) => n.key !== "profile");
  const footer = <Footer onNavigate={(k) => { setTab(k); if (k === "help") setHelpTopic(null); if (k === "explore") backToList(); toTop(); }} />;
  const goTab = (k: Tab) => { setTab(k); if (k === "explore") { backToList(); setExploreMode("all"); } if (k === "messages") setChatId(null); toTop(); };
  // Sponsored slots (flag `sponsored`): shown only while the flag is on; admins then get a design picker.
  const adsCtx = { admin: me?.role === "ADMIN", onOpenCase: openCase, onStudio: flags.studio ? () => goTab("studio") : null };
  const exploreList = tab === "explore" && !caseSlug && !creatorHandle;
  const openHelp = (topic: string | null = null) => { setHelpTopic(topic); setTab("help"); toTop(); };

  /** Onboarding: the screen on show, and the tip due there (none while an opening or a dialog is on screen). */
  const surface: TipSurface | null = tab === "explore" ? (caseSlug ? (data && data.case.slug === caseSlug ? "case" : null) : creatorHandle ? null : "explore")
    : tab === "collection" ? "collection" : tab === "profile" ? "profile" : null;
  const tipBlocked = !!job || !!waiverGate || !!confirmTen || !!confirmPlan || feedbackOpen;
  const tipsAct = tipsStore.act;
  const actTips = useCallback((a: TipsAction) => { tipsAct(a); if (a.seen === "duplicate" || a.off !== undefined || a.reset) setDupShards(null); }, [tipsAct]);
  const learnMore = useCallback((id: TipId) => {
    actTips({ seen: id }); setHelpTopic(TIP_HELP[id]); setTab("help");
    window.scrollTo({ top: 0 }); scrollRef.current?.scrollTo({ top: 0 });
  }, [actTips]);
  const tip = tipBlocked ? null : tipToShow(flags.onboardingTips, tipsStore.state, surface, dupShards !== null);
  const tipsCtx = useMemo(() => ({ enabled: flags.onboardingTips, state: tipsStore.state, act: actTips, learnMore, current: tip }),
    [flags.onboardingTips, tipsStore.state, actTips, learnMore, tip]);

  return (
    <TipsProvider value={tipsCtx}>
    <div className="layout">
      {/* Hidden by the full-screen opening stage: not re-rendered while it plays (see Frozen). */}
      <Frozen frozen={!!job}>{() => (<>
      <aside className="rail">
        <button type="button" className="logo logo-home" aria-label={`OnlyCase · ${t("Back to the main menu")}`} onClick={() => { setTab("explore"); backToList(); setChatId(null); toTop(); }}>Only<b>Case</b></button>
        <nav className="rail-nav">
          {railItems.map((n) => (
            <Fragment key={n.key}>
              <button className={`nav-item${tab === n.key && !(n.key === "explore" && exploreList && exploreMode !== "all") ? " active" : ""}`} aria-current={tab === n.key ? "page" : undefined}
                aria-expanded={n.key === "collection" ? tab === "collection" : undefined} onClick={() => goTab(n.key)}>
                <svg className="i" viewBox="0 0 24 24"><path d={n.icon} /></svg><span>{t(n.label)}</span>{n.key === "messages" && unread > 0 && <span className="badge">{unread}</span>}{n.key === "trades" && tradeOffers > 0 && <span className="badge">{tradeOffers}</span>}{n.key === "beta" && claimable > 0 && <span className="badge">{claimable}</span>}
                {n.key === "collection" && <svg className="nav-chev" viewBox="0 0 24 24" aria-hidden="true"><path d={tab === "collection" ? "M6 9l6 6 6-6" : "M9 6l6 6-6 6"} /></svg>}
              </button>
              {n.key === "explore" && (
                <button className={`nav-item${exploreList && exploreMode === "top" ? " active" : ""}`} aria-current={exploreList && exploreMode === "top" ? "page" : undefined}
                  onClick={() => { setTab("explore"); backToList(); setExploreMode("top"); toTop(); }}>
                  <TrophyIcon /><span>{t("Top creators")}</span>
                </button>
              )}
              {n.key === "explore" && (
                <button className={`nav-item${exploreList && exploreMode === "favourites" ? " active" : ""}`} aria-current={exploreList && exploreMode === "favourites" ? "page" : undefined}
                  onClick={() => { setTab("explore"); backToList(); setExploreMode("favourites"); toTop(); }}>
                  <StarIcon on={false} /><span>{t("Favourites")}</span><span className="nav-count">{favourites.count}</span>
                </button>
              )}
              {/* The member's collections, listed (and scrolled) right under « Collection » while it is open. */}
              {n.key === "collection" && tab === "collection" && <div className="rail-coll" ref={setRailSlot} />}
              {n.key === "collection" && flags.combat && (
                <button className={`nav-item${tab === "combat" ? " active" : ""}`} aria-current={tab === "combat" ? "page" : undefined} onClick={() => goTab("combat")}>
                  <CombatIcon /><span>{t("Card combat")}</span>
                </button>
              )}
            </Fragment>
          ))}
        </nav>
        <div className="rail-foot">
          {me && (
            <button type="button" className={`usercard${tab === "profile" ? " active" : ""}`} title={t("My profile")} aria-current={tab === "profile" ? "page" : undefined} onClick={() => { setTab("profile"); toTop(); }}>
              <span className="avatar sm">{me.username.slice(0, 2).toUpperCase()}</span>
              <span className="usercard-txt"><b>@{me.username}</b><small>{t("Profile")}</small></span>
            </button>
          )}
          <button type="button" className="iconbtn soundbtn" onClick={toggleSound} title={sound ? t("Sound on") : t("Sound off")} aria-label={t("Sound")}>{sound ? "🔊" : "🔇"}</button>
        </div>
      </aside>

      <div className="content">
        <header className="topbar">
          <DevSwitcher onLogout={onLogout} />
          <div className="logo mobile-only">Only<b>Case</b></div>
          <div className="page-title desktop-only">
            <h1>{pageTitle}</h1>
            {crumb && <span>{crumb}</span>}
          </div>
          <div className="chips">
            {coll && tab === "explore" && caseSlug && <span className="chip shards">✦ {coll.shardBalance}</span>}
            {showBuy && flags.purchases && <button className="btn btn-primary btn-sm desktop-only" disabled={!canBuy(1)} onClick={() => buyHere(1)}>{t("+ Open · {price}", { price: eur(price(1)) })}</button>}
            <ThemeMenu />
            <button className={`chip help-chip${tab === "help" ? " on" : ""}`} onClick={() => openHelp()} title={t("Help: how every feature works")} aria-label={t("Help")}>?</button>
            {flags.feedback && (
              <button className="chip beta-chip" onClick={() => setFeedbackOpen(true)} title={t("Report a problem or suggest an idea")} aria-label={t("Beta · Feedback")}>
                <span className="beta-long">{t("Beta · Feedback")}</span><span className="beta-short" aria-hidden>🐞</span>
              </button>
            )}
            {questsOn ? (
              <PointsMenu board={quests} active={tab === "beta"} onGo={(to) => { setBetaSection(to); setTab("beta"); toTop(); }} />
            ) : betaOpen && (
              <button className={`chip beta-chip${tab === "beta" ? " on" : ""}`} onClick={() => { setTab("beta"); toTop(); }} title={t("Report bugs, suggest features and follow your beta score")} aria-label={t("Beta space")}>
                <span className="beta-long">🏆 {t("Beta space")}</span><span className="beta-short" aria-hidden>🏆</span>
              </button>
            )}
            <button className="chip mobile-only" onClick={toggleSound} aria-label={t("Sound")}>{sound ? "🔊" : "🔇"}</button>
          </div>
        </header>

        <div className="scroll" ref={scrollRef}>
        <AdsProvider value={adsCtx}>
        <main className={tab === "collection" ? "main-coll" : undefined}>
          {tab === "explore" && (
            caseSlug ? (
              !data || !coll || data.case.slug !== caseSlug ? <CaseSkeleton /> :
                <CasesView data={data} coll={coll} buyable={flags.purchases} canBuy={canBuy} onBuy={buyHere} remaining={remaining} onBack={backToList} onCreator={openCreator}
                  subscribedPlans={subscribedPlans} onSubscribe={subscribeTo} onOpenSubscription={openFromSubscription} onOpenStreak={openFromStreak}
                  onOpenReferral={flags.referrals ? openWithReferral : null} />
            ) : <AdLayout><ExploreView creatorHandle={creatorHandle} mode={exploreMode} onMode={setExploreMode} onOpenCase={openCase} onOpenCreator={openCreator} onMessage={openChat} onBack={backToList}
                  onOpenCollection={() => { setTab("collection"); backToList(); toTop(); }}
                  onSubscribe={subscribeTo} subscribedPlans={subscribedPlans} toast={toast} /></AdLayout>
          )}
          {tab === "collection" && <CollectionsTab version={collVersion} onCraft={craft} onBuy={buyFromCollection} onOpenCase={openCase} limits={limits} buying={buying}
            waiverNeeded={!!me && !me.withdrawalWaived} railSlot={railSlot} footer={footer} onExplore={() => { setTab("explore"); backToList(); toTop(); }} />}
          {tab === "combat" && (flags.combat ? <CombatView toast={toast} /> : unavailable)}
          {tab === "trades" && (flags.trading ? <TradesView toast={toast} onChanged={() => { refreshTrades(); setCollVersion((v) => v + 1); }} /> : unavailable)}
          {tab === "messages" && (flags.messaging ? <MessagesView openId={chatId} toast={toast} onRead={refreshUnread} /> : unavailable)}
          {tab === "studio" && (flags.studio ? <StudioView toast={toast} onOpenCreator={openCreator} /> : unavailable)}
          {tab === "admin" && me?.role === "ADMIN" && <AdminView toast={toast} initialSection={adminSection} />}
          {tab === "beta" && <BetaHub key={betaSection} section={betaSection} focus={featureFocus} toast={toast} admin={me?.role === "ADMIN"} />}
          {tab === "profile" && <ProfileView toast={toast} onChanged={refreshAfterChange} onLogout={onLogout} onOpenCase={openCase} onOpenCreator={openCreator}
            onCombat={flags.combat ? () => goTab("combat") : null}
            onHelp={() => openHelp()} onFeedback={flags.feedback ? () => setFeedbackOpen(true) : null} />}
          {tab === "help" && <HelpView key={helpTopic ?? ""} initialId={helpTopic} toTop={toTop} onGo={(to, section) => { if (to === "beta" && section) setBetaSection(section); setTab(to); if (to === "explore") backToList(); if (to === "messages") setChatId(null); toTop(); }} />}
          {tab === "fairness" && (fair ? <FairnessView fair={fair} stats={stats} onChange={refreshFair} toast={toast} /> : <p className="section note">{t("Loading…")}</p>)}
        </main>
        </AdsProvider>
        {/* The Collection tab places the footer itself (under its cards, beside its sticky panel). Card combat has none: no link
            to the cases from its screens. */}
        {tab !== "collection" && tab !== "combat" && footer}
        </div>

        {showBuy && flags.purchases && data && (
          <div className="buybar">
            <button className="btn btn-primary" disabled={!canBuy(1)} onClick={() => buyHere(1)}>{t("Open · {price}", { price: eur(price(1)) })}</button>
            <button className="btn btn-gold" disabled={!canBuy(10)} onClick={() => buyHere(10)}>×10 · {eur(price(10))}</button>
          </div>
        )}
        <nav className="tabbar">
          {navItems.map((n) => (
            <button key={n.key} className={`tabbtn${tab === n.key ? " active" : ""}`} aria-current={tab === n.key ? "page" : undefined} onClick={() => goTab(n.key)}>
              <svg className="i" viewBox="0 0 24 24"><path d={n.icon} /></svg><span>{tabLabel(n.label)}</span>{n.key === "messages" && unread > 0 && <span className="badge">{unread}</span>}{n.key === "trades" && tradeOffers > 0 && <span className="badge">{tradeOffers}</span>}{n.key === "beta" && claimable > 0 && <span className="badge">{claimable}</span>}
            </button>
          ))}
        </nav>
      </div>
      </>)}</Frozen>

      {job && (
        <Stage
          key={job.id} job={job} onClose={closeStage} onAgain={again}
          ctx={{ seriesTitle: jobSeries.title, total: jobSeries.total, ownedBefore: jobSeries.owned, pityCfg: job.kind === "open" && job.free ? NO_PITY : stageCase?.pity ?? { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 }, canBuy: (q) => canBuyOf(stageCase, q), labels, topLabel: stageCase?.topTier.label, guaranteeLabel: stageCase?.guaranteeTier.label, fx: jobSeries.fx }}
        />
      )}
      {waiverGate && (
        <div className="modal-back" onClick={() => setWaiverGate(null)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="waiver-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="waiver-title">{t("Before your first opening")}</h3>
            <p className="note">{t("The content is delivered digitally as soon as you open a case. By law, you can only get it immediately if you give up your 14-day right of withdrawal.")}</p>
            <label className="check"><input type="checkbox" checked={waiverTicked} onChange={(e) => setWaiverTicked(e.target.checked)} /><span>{withNode(t("I request immediate delivery of the digital content and I acknowledge that I lose my right of withdrawal once it is delivered ({link}).", { link: MARK }), <Link href="/legal/cgv" target="_blank">{t("Terms of Sale")}</Link>)}</span></label>
            <div className="actions">
              <button className="btn btn-ghost" autoFocus onClick={() => setWaiverGate(null)}>{t("Cancel")}</button>
              <button className="btn btn-primary" disabled={!waiverTicked} onClick={() => void confirmWaiver()}>{t("Continue")}</button>
            </div>
          </div>
        </div>
      )}
      {feedbackOpen && flags.feedback && (
        <FeedbackDialog page={[tab, caseSlug && `case:${caseSlug}`, creatorHandle && `creator:${creatorHandle}`].filter(Boolean).join(" · ")} toast={toast} onClose={() => setFeedbackOpen(false)} />
      )}
      {confirmTen && (
        <div className="modal-back" onClick={() => setConfirmTen(null)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-label={t("Confirm ×10 opening")} onClick={(e) => e.stopPropagation()}>
            <h3>{t("Open 10 cases?")}</h3>
            <p className="note">{withNode(t("You are about to spend {price} on a ×10 opening of {title}. This purchase cannot be undone.", { price: MARK, title: confirmTen.title }), <b>{eur(confirmTen.priceCents)}</b>)}</p>
            <div className="actions">
              <button className="btn btn-ghost" autoFocus onClick={() => setConfirmTen(null)}>{t("Cancel")}</button>
              <button className="btn btn-gold" onClick={() => { const { run } = confirmTen; setConfirmTen(null); run(); }}>{t("Confirm · {price}", { price: eur(confirmTen.priceCents) })}</button>
            </div>
          </div>
        </div>
      )}
      {confirmPlan && (
        <div className="modal-back" onClick={() => setConfirmPlan(null)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="plan-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="plan-title">{t("Subscribe to “{name}”?", { name: confirmPlan.name })}</h3>
            {isFreePlan(confirmPlan)
              ? <p className="note">{t("This subscription is free: you never pay anything. A self-exclusion stops it.")}</p>
              : <p className="note">{withNode(t("You pay {price} now, then the same amount {every} until you cancel.", { price: MARK, every: everyLabel(t, confirmPlan.intervalDays) }), <b>{eur(confirmPlan.priceCents)}</b>)}</p>}
            <p className="note">{t("Each period gives you {terms}, to open whenever you like. Cancel at any time from your profile: the cases already credited stay yours.", { terms: planTerms(t, confirmPlan, confirmPlan.case.name) })}</p>
            {!isFreePlan(confirmPlan) && <p className="note">{t("Renewals count towards your weekly spending limit; a renewal that would exceed it, or a self-exclusion, stops the subscription.")}</p>}
            <div className="actions">
              <button className="btn btn-ghost" autoFocus onClick={() => setConfirmPlan(null)}>{t("Cancel")}</button>
              <button className="btn btn-primary" onClick={() => void doSubscribe(confirmPlan)}>{isFreePlan(confirmPlan) ? t("Subscribe for free") : t("Subscribe · {price}", { price: eur(confirmPlan.priceCents) })}</button>
            </div>
          </div>
        </div>
      )}
      <FavouriteToast />
      {unread > 0 && tab !== "messages" && !job && flags.messaging && (
        <MessageBubble count={unread} lifted={showBuy || tab === "collection"} onOpen={() => { setChatId(null); setTab("messages"); toTop(); }} />
      )}
      {msg && <div className="toast" role="status">{msg}</div>}
      {tip === "welcome" && me && <WelcomeTip name={me.username} />}
      {tip === "explore" && <ExploreTip />}
      {tip === "collection" && <CollectionTip />}
      {tip === "duplicate" && <DuplicateTip shards={dupShards?.shards ?? 0} onDecraft={dupShards?.onDecraft ?? false} />}
    </div>
    </TipsProvider>
  );
}

const excludedOf = (data: CaseData) => !!data.me?.selfExcludedUntil && new Date(data.me.selfExcludedUntil) > new Date();

function CaseSkeleton() {
  const t = useT();
  return (
    <div className="case-page" aria-busy="true" aria-label={t("Loading")}>
      <section className="section hero-sec"><div className="sk sk-line w40" /><div className="sk sk-title" /><div className="sk sk-line w70" /><div className="sk sk-hero" /><div className="sk sk-btns" /></section>
      <div className="case-col"><section className="section"><div className="sk sk-line w30" />{[0, 1, 2, 3, 4].map((i) => <div key={i} className="sk sk-row" />)}</section></div>
    </div>
  );
}

function PityBlock({ data }: { data: CaseData }) {
  const t = useT();
  const me = data.me;
  if (!me) return null;
  const legOn = data.pity.hard < PITY_DISABLED, rareOn = data.pity.rareEvery < PITY_DISABLED;
  if (!legOn && !rareOn) return <p className="note">{t("No guarantee on this drop: every opening is independent.")}</p>;
  const rareLeft = me.rareGuaranteedIn;
  return (
    <div className="pity">
      {legOn && (
        <>
          <div className="kv"><span>🏆 {t("{label} in", { label: data.topTier.label })}</span><b>{t.plural(me.legendaryGuaranteedIn, { one: "{n} opening", other: "{n} openings" })}</b></div>
          <div className="bar gold"><i style={{ width: `${Math.min(100, (me.pity.sinceLegendary / data.pity.hard) * 100)}%` }} /></div>
        </>
      )}
      {rareOn && (
        <>
          <div className="kv"><span>⭐ {t("{label} or better in", { label: data.guaranteeTier.label })}</span><b className={rareLeft <= 1 ? "hot" : ""}>{rareLeft <= 1 ? t("the next one!") : t("{n} openings", { n: rareLeft })}</b></div>
          <div className="bar"><i style={{ width: `${((data.pity.rareEvery - rareLeft) / data.pity.rareEvery) * 100}%` }} /></div>
        </>
      )}
      {legOn && (me.softPityActive
        ? <p className="soft">🔥 {t("Soft pity active: {chance} chance of “{label}” on the next one!", { chance: pct(me.nextLegendaryChance), label: data.topTier.label })}</p>
        : <p className="note">{t("After {n} openings without “{label}”, your odds go up with every opening.", { n: data.pity.softStart + 1, label: data.topTier.label })}</p>)}
    </div>
  );
}

function CasesView({ data, coll, buyable, canBuy, onBuy, remaining, onBack, onCreator, subscribedPlans, onSubscribe, onOpenSubscription, onOpenStreak, onOpenReferral }: {
  data: CaseData; coll: CaseCollection; buyable: boolean; canBuy: (q: 1 | 10) => boolean; onBuy: (q: 1 | 10) => void; remaining: number;
  onBack: () => void; onCreator: (handle: string) => void;
  subscribedPlans: Set<string>; onSubscribe: (p: PlanOffer) => void; onOpenSubscription: (subscriptionId: string, q: 1 | 10) => void;
  onOpenStreak: (rewardId: string, q: 1 | 10) => void;
  /** Null while referrals are switched off. */
  onOpenReferral: ((q: 1 | 10) => void) | null;
}) {
  const t = useT();
  const foils = useFlags().foils;
  const locale = useLocale();
  const save = Math.floor((1 - data.case.bundlePriceCents / (data.case.priceCents * 10)) * 100);
  const missing = coll.total - coll.owned;
  const [reporting, setReporting] = useState(false);
  const tips = useTips();
  const desktop = useDesktop();
  return (
    <div className="case-page">
      <section className="section hero-sec">
        <button className="auth-link" onClick={onBack}>{t("← All drops")}</button>
        <div className="eyebrow">{t("{title} collection", { title: data.series.title })}</div>
        <div className="case-title"><h1>{data.case.name}</h1><FavButton slug={data.case.slug} /></div>
        <p className="by">{withNode(t("by {name}", { name: MARK }), <button className="auth-link inline" onClick={() => onCreator(data.creator.handle)}>{data.creator.displayName}</button>)}</p>
        {data.series.description && <p className="sub">{data.series.description}</p>}
        {/* Onboarding (phone): the odds before the pack and the buy bar. */}
        {tips.current === "case" && !desktop && <CaseTip data={data} />}
        <p className="sub">
          {t.plural(data.series.photoCount, { one: "{n} photo to collect", other: "{n} photos to collect" })} · {missing > 0 ? <b>{t.plural(missing, "{n} missing")}</b> : <b>{t("series complete 🎉")}</b>}.{" "}
          {t("Every duplicate gives you shards ✦ to craft free case openings.")}
        </p>
        {buyable ? (
          <div className="case-hero" onClick={() => canBuy(1) && onBuy(1)} role="button" tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && canBuy(1) && onBuy(1)} aria-label={t("Open a case")}>
            <Pack title={data.series.title} />
            <span className="tap">{t("Tap to open")}</span>
          </div>
        ) : (
          <div className="case-hero"><Pack title={data.series.title} /></div>
        )}
        {buyable && <div className="buy-row">
          <button className="btn btn-primary" disabled={!canBuy(1)} onClick={() => onBuy(1)}>{t("Open · {price}", { price: eur(data.case.priceCents) })}</button>
          <button className="btn btn-gold" disabled={!canBuy(10)} onClick={() => onBuy(10)}>
            ×10 · {eur(data.case.bundlePriceCents)}{save > 0 && <small> −{save}%</small>}
          </button>
        </div>}
        {data.subscriptions.map((s) => (
          <div key={s.id} className="sub-credits">
            <span>🎟 {t("{plan}: {cases} to open", { plan: s.planName, cases: casesLabel(t, s.credits) })}</span>
            <div className="row">
              <button className="btn btn-primary btn-sm" disabled={!buyable || !data.case.active || excludedOf(data)} onClick={() => onOpenSubscription(s.id, 1)}>{t("Open with my subscription")}</button>
              {s.credits >= 10 && <button className="btn btn-gold btn-sm" disabled={!buyable || !data.case.active || excludedOf(data)} onClick={() => onOpenSubscription(s.id, 10)}>×10</button>}
            </div>
          </div>
        ))}
        {data.streakRewards.map((r) => (
          <div key={r.id} className="sub-credits">
            <span>🔥 {t("Streak reward · {days}: {cases} to open", { days: t.plural(r.days, { one: "{n} day", other: "{n} days" }), cases: casesLabel(t, r.credits) })}</span>
            <div className="row">
              <button className="btn btn-primary btn-sm" disabled={!buyable || !data.case.active || excludedOf(data)} onClick={() => onOpenStreak(r.id, 1)}>{t("Open my reward")}</button>
              {r.credits >= 10 && <button className="btn btn-gold btn-sm" disabled={!buyable || !data.case.active || excludedOf(data)} onClick={() => onOpenStreak(r.id, 10)}>×10</button>}
            </div>
          </div>
        ))}
        {onOpenReferral && data.referralCredits > 0 && (
          <div className="sub-credits">
            <span>🎁 {t.plural(data.referralCredits, { one: "Referral credits: {n} free case, for any drop", other: "Referral credits: {n} free cases, for any drop" })}</span>
            <div className="row">
              <button className="btn btn-primary btn-sm" disabled={!buyable || !data.case.active || excludedOf(data)} onClick={() => onOpenReferral(1)}>{t("Open with a referral credit")}</button>
              {data.referralCredits >= 10 && <button className="btn btn-gold btn-sm" disabled={!buyable || !data.case.active || excludedOf(data)} onClick={() => onOpenReferral(10)}>×10</button>}
            </div>
          </div>
        )}
        {!data.case.active && <p className="warn">{t("This drop is no longer on sale.")}</p>}
        {data.me?.spendAlert === "NEAR_LIMIT" && <p className="warn">{t("You have used {spent} of your {limit} weekly limit.", { spent: eur(data.me.weeklySpentCents), limit: eur(data.me.weeklySpendLimitCents ?? 0) })}</p>}
        {data.me?.spendAlert === "HIGH_SPEND" && <p className="warn">{t("You spent {spent} over the last 7 days without a limit. You can set one in your profile.", { spent: eur(data.me.weeklySpentCents) })}</p>}
        {data.me?.selfExcludedUntil && <p className="warn">{t("You are self-excluded until {date}.", { date: new Date(data.me.selfExcludedUntil).toLocaleDateString(locale) })}</p>}
        {buyable && data.case.active && !data.me?.selfExcludedUntil && remaining < data.case.priceCents && <p className="warn">{t("Weekly spending limit reached.")}</p>}
        {buyable && <PurchaseConsent />}
        {data.series.canReport && <button className="auth-link report-link" onClick={() => setReporting(true)}>{t("⚑ Report this collection")}</button>}
        <NoticeLink type="series" id={data.series.slug} />
      </section>
      {reporting && <ReportDialog target={{ seriesSlug: data.series.slug }} onClose={() => setReporting(false)} />}

      <div className="case-col">
      {/* Onboarding: first visit to a case, its odds first (in the page, away from the buy buttons). */}
      {tips.current === "case" && desktop && <CaseTip data={data} />}
      {data.previews.length > 0 && (
        <section className="section">
          <h2>{t("Sneak peek")}</h2>
          <p className="sub">{t("A glimpse of what's inside. Open cases to reveal the full photos.")}</p>
          <div className="peek-grid">
            {data.previews.map((p) => (
              <figure key={p.id} className="peek" style={{ "--c": p.rarity.color } as CSSProperties}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.previewUrl} alt="" loading="lazy" draggable={false} onContextMenu={(e) => e.preventDefault()} />
                <span className="rtag">{p.rarity.label}</span>
                <span className="lock" aria-hidden>🔒</span>
              </figure>
            ))}
          </div>
          {buyable && <button className="btn btn-primary peek-cta" disabled={!canBuy(1)} onClick={() => onBuy(1)}>{t("Unlock yours · {price}", { price: eur(data.case.priceCents) })}</button>}
        </section>
      )}

      {buyable && <PlanList plans={data.plans} mine={subscribedPlans} onSubscribe={onSubscribe} title={t("Subscribe to this drop")} />}

      <section className="section odds-sec">
        <h2>{t("Your odds")}</h2>
        <p className="sub">{t("Advertised rates and actual rates, pity included.")}</p>
        <div className="rates">
          {data.rarities.map((r) => (
            <div key={r.key} className="rate-row" style={{ "--c": r.color } as CSSProperties}>
              <span className="rname"><i className="dot" />{r.label}</span>
              <div className="rbar"><i style={{ width: `${Math.max(2, r.consolidatedRate * 100)}%` }} /></div>
              <b>{pct(r.consolidatedRate)}</b>
              <small>{t.plural(r.photoCount, { one: "{n} photo", other: "{n} photos" })}</small>
            </div>
          ))}
        </div>
        {foils && <p className="note"><span className="foil-text">{t("Foil")}</span> · {t("every draw also has a {pct} chance of being foil, a shiny version of the photo, whatever its rarity.", { pct: pct(FOIL_CHANCE) })}</p>}
      </section>

      <section className="section pity-sec"><h2>{t("Pity")}</h2><PityBlock data={data} /></section>
      <div className="side-boxes"><SideBoxes data={data} coll={coll} remaining={remaining} /></div>
      </div>
    </div>
  );
}

function SideBoxes({ data, coll, remaining }: { data: CaseData; coll: CaseCollection; remaining: number }) {
  const t = useT();
  const me = data.me;
  return (
    <>
      <div className="box">
        <h3>{t("Wallet")}</h3>
        <div className="kv"><span>{t("Shards")}</span><b className="shards">✦ {coll.shardBalance}</b></div>
        {me && (
          <>
            <div className="kv"><span>{t("Spent over 7 days")}</span><b>{eur(me.weeklySpentCents)}</b></div>
            {me.weeklySpendLimitCents != null && (
              <>
                <div className="bar"><i style={{ width: `${Math.min(100, (me.weeklySpentCents / me.weeklySpendLimitCents) * 100)}%` }} /></div>
                <p className="note">{t("Limit {limit} · {left} left", { limit: eur(me.weeklySpendLimitCents), left: eur(Math.max(0, remaining)) })}</p>
              </>
            )}
          </>
        )}
      </div>
      <div className="box">
        <h3>{t("Collection")}</h3>
        <div className="kv"><span>{data.series.title}</span><b>{coll.owned}/{coll.total}</b></div>
        <div className="bar"><i style={{ width: `${(coll.owned / coll.total) * 100}%` }} /></div>
      </div>
    </>
  );
}

function FairnessView({ fair, stats, onChange, toast }: { fair: Fairness; stats: PublicStats | null; onChange: () => Promise<void>; toast: (m: string) => void }) {
  const t = useT();
  const [seed, setSeed] = useState(fair.clientSeed ?? "");
  async function saveSeed() {
    try {
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: seed }) });
      toast(t("Client seed updated")); await onChange();
    } catch (e) { toast((e as Error).message); }
  }
  async function rotate() {
    try {
      const r = await api<{ checked: number; mismatches: unknown[]; photoMismatches: unknown[]; foilMismatches: unknown[] }>("/api/fairness/rotate", { method: "POST" });
      const bad = r.mismatches.length + r.photoMismatches.length + r.foilMismatches.length;
      toast(bad ? t.plural(bad, { one: "{n} inconsistent draw!", other: "{n} inconsistent draws!" }) : t.plural(r.checked, { one: "Seed revealed: {n} draw verified ✓ (rarity and photo)", other: "Seed revealed: {n} draws verified ✓ (rarity and photo)" })); setSeed(""); await onChange();
    } catch (e) { toast((e as Error).message); }
  }
  return (
    <div className="page-grid">
      <section className="section">
        <h2>{t("Verifiable draws")}</h2>
        <p className="sub">{boldMarked(t("Every draw comes from an HMAC-SHA256 computation (server seed + your seed + draw number). The seed hash is published {before} your draws, then your client seed is chosen {after}: the server therefore cannot rig its seed for you. The seed is revealed on rotation so you can re-verify everything (rarity and photo).", { before: MARK + t("before") + MARK, after: MARK + t("after") + MARK }))}</p>
        <b>{t("Active seed hash")}</b><div className="mono">{fair.activeSeedHash}</div>
        <div className="kv"><span>{t("Next draw number")}</span><b>{fair.nextNonce}</b></div>
        <b>{t("Your client seed")}</b>
        {!fair.clientSeedBound && <p className="soft">{t("New server seed published: your client seed will be generated by your browser at your next opening (or pick it here now).")}</p>}
        <div className="row"><input type="text" value={seed} onChange={(e) => setSeed(e.target.value)} /><button className="btn btn-outline btn-sm" onClick={saveSeed}>{t("Save")}</button></div>
        <div className="row" style={{ marginTop: 12 }}><button className="btn btn-primary btn-sm" onClick={rotate}>{t("Reveal and renew the seed")}</button></div>
      </section>

      {stats && (
        <section className="section">
          <h2>{t("Public statistics")}</h2>
          <p className="sub">{t.plural(stats.totalOpenings, { one: "{n} opening in total. Advertised, actual with pity, and observed.", other: "{n} openings in total. Advertised, actual with pity, and observed." })}</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t("Rarity")}</th><th>{t("Advertised")}</th><th>{t("Actual")}</th><th>{t("Observed")}</th></tr></thead>
              <tbody>
                {stats.rarities.map((r) => (
                  <tr key={r.key}>
                    <td><i className="dot" style={{ "--c": r.color } as CSSProperties} /> {r.label}</td>
                    <td>{pct(r.baseRate)}</td><td>{pct(r.consolidatedRate)}</td><td>{pct(r.observedRate)} <small>({r.observedCount})</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="section">
        <h2>{t("Revealed seeds")}</h2>
        {fair.revealedSeeds.length === 0 && <p className="note">{t("None yet.")}</p>}
        {fair.revealedSeeds.map((s) => (
          <div key={s.id}>
            <div className="note">{t.plural(s.nextNonce, { one: "{n} draw · hash", other: "{n} draws · hash" })}</div><div className="mono">{s.hash}</div>
            <div className="note">{t("seed")}</div><div className="mono">{s.seed}</div>
            <VerifyButton id={s.id} />
          </div>
        ))}
      </section>
    </div>
  );
}

function VerifyButton({ id }: { id: string }) {
  const t = useT();
  const [out, setOut] = useState<string | null>(null);
  async function run() {
    try {
      const r = await api<Record<string, unknown>>(`/api/fairness/seeds/${id}/verify`);
      setOut(JSON.stringify(r));
    } catch (e) { setOut((e as Error).message); }
  }
  return <div className="row"><button className="btn btn-outline btn-sm" onClick={run}>{t("Verify")}</button>{out && <span className="note">{out}</span>}</div>;
}


/** Card combat (side menu): two crossed cards. */
function CombatIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5 10 4l4 10-6 2.5zM14 4.5l6 2-3.5 11-6-2M7 9l2 4" /></svg>;
}
