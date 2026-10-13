"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { invalidateCases, loadCase } from "./case-cache";
import { CollectionsTab } from "./explore";
import { ExploreView } from "./explore";
import { Footer } from "./footer";
import { AdminView } from "./admin";
import { MessageBubble, MessagesView } from "./messages";
import { setSoundEnabled, unlockAudio } from "./fx";
import { Pack } from "./pack";
import { ProfileView } from "./profile";
import { Stage, type Job } from "./stage";
import { StudioView } from "./studio";
import {
  api, eur, PITY_DISABLED, pct, randomClientSeed,
  type CaseCollection, type CaseData, type Collection, type CraftCase, type Fairness, type OpenResult, type Photo, type PublicStats, type ShowCard,
} from "./types";

type Tab = "explore" | "collection" | "messages" | "studio" | "fairness" | "profile" | "admin";
const NAV: { key: Tab; label: string; icon: string }[] = [
  { key: "explore", label: "Explore", icon: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" },
  { key: "collection", label: "Collection", icon: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" },
  { key: "messages", label: "Messages", icon: "M4 5h16v11H9l-5 4zM8 9h8M8 12h5" },
  { key: "studio", label: "Studio", icon: "M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z" },
  { key: "fairness", label: "Fairness", icon: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4" },
  { key: "profile", label: "Profile", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7" },
];
/** Shown to moderators only. */
const ADMIN_NAV = { key: "admin" as const, label: "Moderation", icon: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM12 8v5M12 16v.5" };

type JobSeries = { title: string; total: number; owned: number };
/** A crafted opening can belong to a case other than the page being viewed: no pity hint is shown for it. */
const NO_PITY = { softStart: PITY_DISABLED - 2, softStep: 0, hard: PITY_DISABLED, rareEvery: PITY_DISABLED };

export function App({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>("explore");
  const [caseSlug, setCaseSlug] = useState<string | null>(null);
  const [creatorHandle, setCreatorHandle] = useState<string | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [data, setData] = useState<CaseData | null>(null);
  const [coll, setColl] = useState<CaseCollection | null>(null);
  const [fair, setFair] = useState<Fairness | null>(null);
  const [stats, setStats] = useState<PublicStats | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  /** ×10 purchases ask for a confirmation first; holds the action to run once confirmed. */
  const [confirmTen, setConfirmTen] = useState<(() => void) | null>(null);
  const [jobSeries, setJobSeries] = useState<JobSeries>({ title: "", total: 0, owned: 0 });
  const [msg, setMsg] = useState<string | null>(null);
  const [sound, setSound] = useState(true);
  const [collVersion, setCollVersion] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const toTop = () => { window.scrollTo({ top: 0 }); scrollRef.current?.scrollTo({ top: 0 }); };
  const [me, setMe] = useState<{ username: string; email: string; role: string; withdrawalWaived: boolean } | null>(null);
  const [waiverGate, setWaiverGate] = useState<(() => void) | null>(null);
  const [waiverTicked, setWaiverTicked] = useState(false);
  useEffect(() => { fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m) => m && setMe({ username: m.username, email: m.email, role: m.role, withdrawalWaived: m.withdrawalWaived })).catch(() => {}); }, []);

  useEffect(() => {
    queueMicrotask(() => { try { setSound(localStorage.getItem("oc-sound") !== "0"); } catch { /* ignored */ } });
  }, []);
  useEffect(() => { setSoundEnabled(sound); }, [sound]);
  const toggleSound = () => {
    setSound((s) => { try { localStorage.setItem("oc-sound", s ? "0" : "1"); } catch { /* ignored */ } return !s; });
  };

  const refreshUnread = useCallback(() => {
    fetch("/api/messages/unread").then((r) => (r.ok ? r.json() : null)).then((r) => r && setUnread(r.unread)).catch(() => {});
  }, []);
  useEffect(() => {
    queueMicrotask(refreshUnread);
    const t = setInterval(refreshUnread, 15000);
    return () => clearInterval(t);
  }, [refreshUnread]);
  const toast = useCallback((m: string) => { setMsg(m); setTimeout(() => setMsg(null), 3200); }, []);
  async function openChat(handle: string) {
    try {
      const r = await api<{ id: string }>("/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ creator: handle }) });
      setChatId(r.id); setTab("messages"); toTop();
    } catch (e) { toast((e as Error).message); }
  }
  /** Draw page: a single request (the collection summary is included). `fresh` bypasses the cache. */
  const refreshCase = useCallback(async (fresh = false) => {
    if (!caseSlug) { setData(null); setColl(null); return; }
    try {
      const d = await loadCase(caseSlug, fresh);
      setData(d); setColl(d.collection);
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
  const refreshAfterChange = useCallback(async () => { invalidateCases(); await refreshCase(true); }, [refreshCase]);

  const remaining = data?.me && data.me.weeklySpendLimitCents != null ? data.me.weeklySpendLimitCents - data.me.weeklySpentCents : Infinity;
  const price = (q: 1 | 10) => (q === 10 ? data?.case.bundlePriceCents : data?.case.priceCents) ?? 0;
  const excluded = !!data?.me?.selfExcludedUntil;
  const canBuy = (q: 1 | 10) => !!data?.case.active && !excluded && price(q) <= remaining;

  function start(q: 1 | 10, seriesInfo: JobSeries) {
    if (!caseSlug) return;
    unlockAudio();
    setJobSeries(seriesInfo);
    const idem = crypto.randomUUID();
    const open = () => api<OpenResult>(`/api/cases/${caseSlug}/open`, {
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
    promise.then(() => { setCollVersion((v) => v + 1); return refreshAfterChange(); }, () => {}); // refreshes limit, shards and pity behind the opening screen
    setJob({ kind: "open", id: crypto.randomUUID(), quantity: q, promise });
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
  function buy(q: 1 | 10) {
    withWaiver(() => {
      if (q === 10 && data?.case.active && canBuy(10)) { setConfirmTen(() => () => doBuy(10)); return; }
      doBuy(q);
    });
  }
  function doBuy(q: 1 | 10) {
    if (!data || !coll) return;
    if (!canBuy(q)) { toast(excluded ? "You are self-excluded: purchases are unavailable." : data.case.active ? "Weekly spending limit reached." : "This drop is no longer on sale."); return; }
    start(q, { title: data.series.title, total: coll.total, owned: coll.owned });
  }
  async function closeStage() { setJob(null); setCollVersion((v) => v + 1); await refreshAfterChange(); }
  function again(q: 1 | 10) {
    if (q === 10 && canBuy(10)) { setConfirmTen(() => () => void doAgain(10)); return; }
    void doAgain(q);
  }
  async function doAgain(q: 1 | 10) {
    if (!data) return;
    const d = await loadCase(data.case.slug, true).catch(() => data);
    const c = d.collection ?? coll;
    if (c) start(q, { title: data.series.title, total: c.total, owned: c.owned });
  }

  /** Crafts a case: spends the collection's shards on a free opening, shown on the same stage as a purchased one. */
  function craft(c: Collection, k: CraftCase) {
    unlockAudio();
    setJobSeries({ title: c.series.title, total: c.total, owned: c.owned });
    const idem = crypto.randomUUID();
    const run = () => api<OpenResult>(`/api/cases/${k.slug}/craft`, { method: "POST", headers: { "Idempotency-Key": idem } });
    const promise = run().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return run();
    });
    promise.then(() => setCollVersion((v) => v + 1), () => {}); // refreshes the shard balance behind the opening screen
    setJob({ kind: "open", id: crypto.randomUUID(), quantity: 1, promise, free: true });
  }
  function view(c: Collection, p: Photo) {
    if (!p.imageUrl) return;
    unlockAudio();
    const t = c.tiers.findIndex((x) => x.key === p.rarity);
    const ref = c.tiers[Math.max(0, t)];
    const level = c.tiers.length <= 1 ? 0 : Math.round((Math.max(0, t) * 4) / (c.tiers.length - 1));
    const card: ShowCard = { tier: { ...ref, level, index: Math.max(0, t) }, photo: { id: p.id, number: p.number, title: p.title, imageUrl: p.imageUrl, kind: p.kind }, badge: `Owned ×${p.quantity}` };
    setJobSeries({ title: c.series.title, total: c.total, owned: c.owned });
    setJob({ kind: "show", id: crypto.randomUUID(), card });
  }

  const openCase = (slug: string) => { setCaseSlug(slug); setCreatorHandle(null); setTab("explore"); toTop(); };
  const openCreator = (handle: string) => { setCreatorHandle(handle); setCaseSlug(null); setTab("explore"); toTop(); };
  const backToList = () => { setCaseSlug(null); setCreatorHandle(null); };

  const labels = useMemo(() => ({ one: `Open again · ${eur(price(1))}`, ten: `×10 · ${eur(price(10))}` }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data]);
  const navItems = me?.role === "ADMIN" ? [...NAV, ADMIN_NAV] : NAV;
  const showBuy = tab === "explore" && !!data && !!caseSlug;
  const pageTitle = { messages: "Messages", explore: caseSlug && data ? data.case.name : creatorHandle ? "Creator" : "Explore", collection: "My collection", studio: "Creator studio", fairness: "Fairness & verifiable draws", profile: "My profile", admin: "Moderation" }[tab];
  const crumb = tab === "explore" && caseSlug && data ? `by ${data.creator.displayName}` : tab === "explore" && creatorHandle ? `@${creatorHandle}` : null;

  return (
    <div className="layout">
      <aside className="rail">
        <div className="logo">Only<b>Case</b></div>
        <nav>
          {navItems.map((n) => (
            <button key={n.key} className={`nav-item${tab === n.key ? " active" : ""}`} onClick={() => { setTab(n.key); if (n.key === "explore") backToList(); if (n.key === "messages") setChatId(null); toTop(); }}>
              <svg className="i" viewBox="0 0 24 24"><path d={n.icon} /></svg><span>{n.label}</span>{n.key === "messages" && unread > 0 && <span className="badge">{unread}</span>}
            </button>
          ))}
        </nav>
        <div className="rail-foot">
          <button className="nav-item sound" onClick={toggleSound}>{sound ? "🔊" : "🔇"}<span>Sound {sound ? "on" : "off"}</span></button>
          {me && (
            <div className="usercard">
              <div className="avatar sm">{me.username.slice(0, 2).toUpperCase()}</div>
              <div className="who"><b>@{me.username}</b><small>{me.email}</small></div>
              <button className="iconbtn" onClick={onLogout} title="Log out" aria-label="Log out">⎋</button>
            </div>
          )}
        </div>
      </aside>

      <div className="content">
        <header className="topbar">
          <div className="logo mobile-only">Only<b>Case</b></div>
          <div className="page-title desktop-only">
            <h1>{pageTitle}</h1>
            {crumb && <span>{crumb}</span>}
          </div>
          <div className="chips">
            {coll && tab === "explore" && caseSlug && <span className="chip shards">✦ {coll.shardBalance}</span>}
            {showBuy && <button className="btn btn-primary btn-sm desktop-only" disabled={!canBuy(1)} onClick={() => buy(1)}>+ Open · {eur(price(1))}</button>}
            <button className="chip mobile-only" onClick={toggleSound} aria-label="Sound">{sound ? "🔊" : "🔇"}</button>
          </div>
        </header>

        <div className="scroll" ref={scrollRef}>
        <main>
          {tab === "explore" && (
            caseSlug ? (
              !data || !coll || data.case.slug !== caseSlug ? <CaseSkeleton /> :
                <CasesView data={data} coll={coll} canBuy={canBuy} onBuy={buy} remaining={remaining} onBack={backToList} onCreator={openCreator} />
            ) : <ExploreView creatorHandle={creatorHandle} onOpenCase={openCase} onOpenCreator={openCreator} onMessage={openChat} onBack={backToList} />
          )}
          {tab === "collection" && <CollectionsTab version={collVersion} onCraft={craft} onView={view} onExplore={() => { setTab("explore"); backToList(); }} />}
          {tab === "messages" && <MessagesView openId={chatId} toast={toast} onRead={refreshUnread} />}
          {tab === "studio" && <StudioView toast={toast} onOpenCreator={openCreator} />}
          {tab === "admin" && me?.role === "ADMIN" && <AdminView toast={toast} />}
          {tab === "profile" && <ProfileView toast={toast} onChanged={refreshAfterChange} onLogout={onLogout} />}
          {tab === "fairness" && (fair ? <FairnessView fair={fair} stats={stats} onChange={refreshFair} toast={toast} /> : <p className="section note">Loading…</p>)}
        </main>
        <Footer onNavigate={(t) => { setTab(t); if (t === "explore") backToList(); toTop(); }} />
        </div>

        {showBuy && data && (
          <div className="buybar">
            <button className="btn btn-primary" disabled={!canBuy(1)} onClick={() => buy(1)}>Open · {eur(price(1))}</button>
            <button className="btn btn-gold" disabled={!canBuy(10)} onClick={() => buy(10)}>×10 · {eur(price(10))}</button>
          </div>
        )}
        <nav className="tabbar">
          {navItems.map((n) => (
            <button key={n.key} className={`tabbtn${tab === n.key ? " active" : ""}`} onClick={() => { setTab(n.key); if (n.key === "explore") backToList(); if (n.key === "messages") setChatId(null); }}>
              <svg className="i" viewBox="0 0 24 24"><path d={n.icon} /></svg><span>{n.label}</span>{n.key === "messages" && unread > 0 && <span className="badge">{unread}</span>}
            </button>
          ))}
        </nav>
      </div>

      {job && (
        <Stage
          key={job.id} job={job} onClose={closeStage} onAgain={again}
          ctx={{ seriesTitle: jobSeries.title, total: jobSeries.total, ownedBefore: jobSeries.owned, pityCfg: job.kind === "open" && job.free ? NO_PITY : data?.pity ?? { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 }, canBuy, labels, topLabel: data?.topTier.label, guaranteeLabel: data?.guaranteeTier.label }}
        />
      )}
      {waiverGate && (
        <div className="modal-back" onClick={() => setWaiverGate(null)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="waiver-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="waiver-title">Before your first opening</h3>
            <p className="note">The content is delivered digitally as soon as you open a case. By law, you can only get it immediately if you give up your 14-day right of withdrawal.</p>
            <label className="check"><input type="checkbox" checked={waiverTicked} onChange={(e) => setWaiverTicked(e.target.checked)} /><span>I request immediate delivery of the digital content and I acknowledge that I lose my right of withdrawal once it is delivered (<Link href="/legal/cgv" target="_blank">Terms of Sale</Link>).</span></label>
            <div className="actions">
              <button className="btn btn-ghost" autoFocus onClick={() => setWaiverGate(null)}>Cancel</button>
              <button className="btn btn-primary" disabled={!waiverTicked} onClick={() => void confirmWaiver()}>Continue</button>
            </div>
          </div>
        </div>
      )}
      {confirmTen && (
        <div className="modal-back" onClick={() => setConfirmTen(null)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-label="Confirm ×10 opening" onClick={(e) => e.stopPropagation()}>
            <h3>Open 10 cases?</h3>
            <p className="note">You are about to spend <b>{eur(price(10))}</b> on a ×10 opening{data ? ` of ${data.series.title}` : ""}. This purchase cannot be undone.</p>
            <div className="actions">
              <button className="btn btn-ghost" autoFocus onClick={() => setConfirmTen(null)}>Cancel</button>
              <button className="btn btn-gold" onClick={() => { const run = confirmTen; setConfirmTen(null); run(); }}>Confirm · {eur(price(10))}</button>
            </div>
          </div>
        </div>
      )}
      {unread > 0 && tab !== "messages" && !job && (
        <MessageBubble count={unread} lifted={showBuy} onOpen={() => { setChatId(null); setTab("messages"); toTop(); }} />
      )}
      {msg && <div className="toast" role="status">{msg}</div>}
    </div>
  );
}

function CaseSkeleton() {
  return (
    <div className="case-page" aria-busy="true" aria-label="Loading">
      <section className="section hero-sec"><div className="sk sk-line w40" /><div className="sk sk-title" /><div className="sk sk-line w70" /><div className="sk sk-hero" /><div className="sk sk-btns" /></section>
      <div className="case-col"><section className="section"><div className="sk sk-line w30" />{[0, 1, 2, 3, 4].map((i) => <div key={i} className="sk sk-row" />)}</section></div>
    </div>
  );
}

function PityBlock({ data }: { data: CaseData }) {
  const me = data.me;
  if (!me) return null;
  const legOn = data.pity.hard < PITY_DISABLED, rareOn = data.pity.rareEvery < PITY_DISABLED;
  if (!legOn && !rareOn) return <p className="note">No guarantee on this drop: every opening is independent.</p>;
  const rareLeft = me.rareGuaranteedIn;
  return (
    <div className="pity">
      {legOn && (
        <>
          <div className="kv"><span>🏆 {data.topTier.label} in</span><b>{me.legendaryGuaranteedIn} {me.legendaryGuaranteedIn === 1 ? "opening" : "openings"}</b></div>
          <div className="bar gold"><i style={{ width: `${Math.min(100, (me.pity.sinceLegendary / data.pity.hard) * 100)}%` }} /></div>
        </>
      )}
      {rareOn && (
        <>
          <div className="kv"><span>⭐ {data.guaranteeTier.label} or better in</span><b className={rareLeft <= 1 ? "hot" : ""}>{rareLeft <= 1 ? "the next one!" : `${rareLeft} ${rareLeft === 1 ? "opening" : "openings"}`}</b></div>
          <div className="bar"><i style={{ width: `${((data.pity.rareEvery - rareLeft) / data.pity.rareEvery) * 100}%` }} /></div>
        </>
      )}
      {legOn && (me.softPityActive
        ? <p className="soft">🔥 Soft pity active: {pct(me.nextLegendaryChance)} chance of “{data.topTier.label}” on the next one!</p>
        : <p className="note">After {data.pity.softStart + 1} openings without “{data.topTier.label}”, your odds go up with every opening.</p>)}
    </div>
  );
}

function CasesView({ data, coll, canBuy, onBuy, remaining, onBack, onCreator }: {
  data: CaseData; coll: CaseCollection; canBuy: (q: 1 | 10) => boolean; onBuy: (q: 1 | 10) => void; remaining: number;
  onBack: () => void; onCreator: (handle: string) => void;
}) {
  const save = Math.round((1 - data.case.bundlePriceCents / (data.case.priceCents * 10)) * 100);
  const missing = coll.total - coll.owned;
  return (
    <div className="case-page">
      <section className="section hero-sec">
        <button className="auth-link" onClick={onBack}>← All drops</button>
        <div className="eyebrow">{data.series.title} collection</div>
        <h1>{data.case.name}</h1>
        <p className="by">by <button className="auth-link inline" onClick={() => onCreator(data.creator.handle)}>{data.creator.displayName}</button></p>
        {data.series.description && <p className="sub">{data.series.description}</p>}
        <p className="sub">
          {data.series.photoCount} {data.series.photoCount === 1 ? "photo" : "photos"} to collect · {missing > 0 ? <b>{missing} missing</b> : <b>series complete 🎉</b>}.
          Every duplicate gives you shards ✦ to craft free case openings.
        </p>
        <div className="case-hero" onClick={() => canBuy(1) && onBuy(1)} role="button" tabIndex={0}
          onKeyDown={(e) => e.key === "Enter" && canBuy(1) && onBuy(1)} aria-label="Open a case">
          <Pack title={data.series.title} />
          <span className="tap">Tap to open</span>
        </div>
        <div className="buy-row">
          <button className="btn btn-primary" disabled={!canBuy(1)} onClick={() => onBuy(1)}>Open · {eur(data.case.priceCents)}</button>
          <button className="btn btn-gold" disabled={!canBuy(10)} onClick={() => onBuy(10)}>
            ×10 · {eur(data.case.bundlePriceCents)}{save > 0 && <small> −{save}%</small>}
          </button>
        </div>
        {!data.case.active && <p className="warn">This drop is no longer on sale.</p>}
        {data.me?.selfExcludedUntil && <p className="warn">You are self-excluded until {new Date(data.me.selfExcludedUntil).toLocaleDateString()}.</p>}
        {data.case.active && !data.me?.selfExcludedUntil && remaining < data.case.priceCents && <p className="warn">Weekly spending limit reached.</p>}
        <p className="note consent">By opening a case, you request immediate delivery of the digital content and waive your right of withdrawal (<Link href="/legal/cgv">Terms of Sale</Link>). Random result, no monetary value (<Link href="/legal/jeu-responsable">odds</Link>). Payment simulated locally.</p>
      </section>

      <div className="case-col">
      {data.previews.length > 0 && (
        <section className="section">
          <h2>Sneak peek</h2>
          <p className="sub">A glimpse of what&apos;s inside. Open cases to reveal the full photos.</p>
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
          <button className="btn btn-primary peek-cta" disabled={!canBuy(1)} onClick={() => onBuy(1)}>Unlock yours · {eur(data.case.priceCents)}</button>
        </section>
      )}

      <section className="section">
        <h2>Your odds</h2>
        <p className="sub">Advertised rates and actual rates, pity included.</p>
        <div className="rates">
          {data.rarities.map((r) => (
            <div key={r.key} className="rate-row" style={{ "--c": r.color } as CSSProperties}>
              <span className="rname"><i className="dot" />{r.label}</span>
              <div className="rbar"><i style={{ width: `${Math.max(2, r.consolidatedRate * 100)}%` }} /></div>
              <b>{pct(r.consolidatedRate)}</b>
              <small>{r.photoCount} {r.photoCount === 1 ? "photo" : "photos"}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="section pity-sec"><h2>Pity</h2><PityBlock data={data} /></section>
      <div className="side-boxes"><SideBoxes data={data} coll={coll} remaining={remaining} /></div>
      </div>
    </div>
  );
}

function SideBoxes({ data, coll, remaining }: { data: CaseData; coll: CaseCollection; remaining: number }) {
  const me = data.me;
  return (
    <>
      <div className="box">
        <h3>Wallet</h3>
        <div className="kv"><span>Shards</span><b className="shards">✦ {coll.shardBalance}</b></div>
        {me && (
          <>
            <div className="kv"><span>Spent over 7 days</span><b>{eur(me.weeklySpentCents)}</b></div>
            {me.weeklySpendLimitCents != null && (
              <>
                <div className="bar"><i style={{ width: `${Math.min(100, (me.weeklySpentCents / me.weeklySpendLimitCents) * 100)}%` }} /></div>
                <p className="note">Limit {eur(me.weeklySpendLimitCents)} · {eur(Math.max(0, remaining))} left</p>
              </>
            )}
          </>
        )}
      </div>
      <div className="box">
        <h3>Collection</h3>
        <div className="kv"><span>{data.series.title}</span><b>{coll.owned}/{coll.total}</b></div>
        <div className="bar"><i style={{ width: `${(coll.owned / coll.total) * 100}%` }} /></div>
      </div>
    </>
  );
}

function FairnessView({ fair, stats, onChange, toast }: { fair: Fairness; stats: PublicStats | null; onChange: () => Promise<void>; toast: (m: string) => void }) {
  const [seed, setSeed] = useState(fair.clientSeed ?? "");
  async function saveSeed() {
    try {
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: seed }) });
      toast("Client seed updated"); await onChange();
    } catch (e) { toast((e as Error).message); }
  }
  async function rotate() {
    try {
      const r = await api<{ checked: number; mismatches: unknown[]; photoMismatches: unknown[] }>("/api/fairness/rotate", { method: "POST" });
      const bad = r.mismatches.length + r.photoMismatches.length;
      toast(bad ? `${bad} inconsistent ${bad === 1 ? "draw" : "draws"}!` : `Seed revealed: ${r.checked} ${r.checked === 1 ? "draw" : "draws"} verified ✓ (rarity and photo)`); setSeed(""); await onChange();
    } catch (e) { toast((e as Error).message); }
  }
  return (
    <div className="page-grid">
      <section className="section">
        <h2>Verifiable draws</h2>
        <p className="sub">Every draw comes from an HMAC-SHA256 computation (server seed + your seed + draw number). The seed hash is published <b>before</b> your draws, then your client seed is chosen <b>after</b>: the server therefore cannot rig its seed for you. The seed is revealed on rotation so you can re-verify everything (rarity and photo).</p>
        <b>Active seed hash</b><div className="mono">{fair.activeSeedHash}</div>
        <div className="kv"><span>Next draw number</span><b>{fair.nextNonce}</b></div>
        <b>Your client seed</b>
        {!fair.clientSeedBound && <p className="soft">New server seed published: your client seed will be generated by your browser at your next opening (or pick it here now).</p>}
        <div className="row"><input type="text" value={seed} onChange={(e) => setSeed(e.target.value)} /><button className="btn btn-outline btn-sm" onClick={saveSeed}>Save</button></div>
        <div className="row" style={{ marginTop: 12 }}><button className="btn btn-primary btn-sm" onClick={rotate}>Reveal and renew the seed</button></div>
      </section>

      {stats && (
        <section className="section">
          <h2>Public statistics</h2>
          <p className="sub">{stats.totalOpenings} {stats.totalOpenings === 1 ? "opening" : "openings"} in total. Advertised, actual with pity, and observed.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Rarity</th><th>Advertised</th><th>Actual</th><th>Observed</th></tr></thead>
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
        <h2>Revealed seeds</h2>
        {fair.revealedSeeds.length === 0 && <p className="note">None yet.</p>}
        {fair.revealedSeeds.map((s) => (
          <div key={s.id}>
            <div className="note">{s.nextNonce} {s.nextNonce === 1 ? "draw" : "draws"} · hash</div><div className="mono">{s.hash}</div>
            <div className="note">seed</div><div className="mono">{s.seed}</div>
            <VerifyButton id={s.id} />
          </div>
        ))}
      </section>
    </div>
  );
}

function VerifyButton({ id }: { id: string }) {
  const [out, setOut] = useState<string | null>(null);
  async function run() {
    try {
      const r = await api<Record<string, unknown>>(`/api/fairness/seeds/${id}/verify`);
      setOut(JSON.stringify(r));
    } catch (e) { setOut((e as Error).message); }
  }
  return <div className="row"><button className="btn btn-outline btn-sm" onClick={run}>Verify</button>{out && <span className="note">{out}</span>}</div>;
}

