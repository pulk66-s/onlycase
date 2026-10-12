"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { CollectionsTab } from "./explore";
import { ExploreView } from "./explore";
import { Footer } from "./footer";
import { setSoundEnabled, unlockAudio } from "./fx";
import { Pack } from "./pack";
import { ProfileView } from "./profile";
import { Stage, type Job } from "./stage";
import { StudioView } from "./studio";
import {
  api, color, eur, PITY_DISABLED, pct, randomClientSeed, RARITY_LABEL,
  type CaseData, type Collection, type Fairness, type OpenResult, type Photo, type PublicStats, type Rarity, type ShowCard,
} from "./types";

type Tab = "explore" | "collection" | "studio" | "fairness" | "profile";
const NAV: { key: Tab; label: string; icon: string }[] = [
  { key: "explore", label: "Explore", icon: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" },
  { key: "collection", label: "Collection", icon: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" },
  { key: "studio", label: "Studio", icon: "M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z" },
  { key: "fairness", label: "Fairness", icon: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4" },
  { key: "profile", label: "Profile", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7" },
];

type JobSeries = { title: string; total: number; owned: number };

export function App({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>("explore");
  const [caseSlug, setCaseSlug] = useState<string | null>(null);
  const [creatorHandle, setCreatorHandle] = useState<string | null>(null);
  const [data, setData] = useState<CaseData | null>(null);
  const [coll, setColl] = useState<Collection | null>(null);
  const [fair, setFair] = useState<Fairness | null>(null);
  const [stats, setStats] = useState<PublicStats | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobSeries, setJobSeries] = useState<JobSeries>({ title: "", total: 0, owned: 0 });
  const [msg, setMsg] = useState<string | null>(null);
  const [sound, setSound] = useState(true);
  const [collVersion, setCollVersion] = useState(0);

  useEffect(() => {
    queueMicrotask(() => { try { setSound(localStorage.getItem("oc-sound") !== "0"); } catch { /* ignored */ } });
  }, []);
  useEffect(() => { setSoundEnabled(sound); }, [sound]);
  const toggleSound = () => {
    setSound((s) => { try { localStorage.setItem("oc-sound", s ? "0" : "1"); } catch { /* ignored */ } return !s; });
  };

  const toast = useCallback((m: string) => { setMsg(m); setTimeout(() => setMsg(null), 3200); }, []);
  const refresh = useCallback(async () => {
    try {
      const f = await api<Fairness>("/api/fairness");
      setFair(f);
      if (caseSlug) {
        const d = await api<CaseData>(`/api/cases/${caseSlug}`);
        const [c, s] = await Promise.all([
          api<Collection>(`/api/series/${d.series.slug}/collection`),
          api<PublicStats>(`/api/cases/${caseSlug}/stats`),
        ]);
        setData(d); setColl(c); setStats(s);
      } else { setData(null); setColl(null); setStats(null); }
    } catch (e) { toast((e as Error).message); }
  }, [toast, caseSlug]);
  useEffect(() => { queueMicrotask(() => void refresh()); }, [refresh]);

  const remaining = data?.me && data.me.weeklySpendLimitCents != null ? data.me.weeklySpendLimitCents - data.me.weeklySpentCents : Infinity;
  const price = (q: 1 | 10) => (q === 10 ? data?.case.bundlePriceCents : data?.case.priceCents) ?? 0;
  const canBuy = (q: 1 | 10) => !!data?.case.active && price(q) <= remaining;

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
    // After a rotation, the client seed is chosen here, by the browser, once the new hash is published.
    const promise = open().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return open();
    });
    promise.then(() => { setCollVersion((v) => v + 1); return refresh(); }, () => {}); // updates limit, shards and pity behind the opening screen
    setJob({ kind: "open", id: crypto.randomUUID(), quantity: q, promise });
  }
  function buy(q: 1 | 10) {
    if (!data || !coll) return;
    if (!canBuy(q)) { toast(data.case.active ? "Weekly spending limit reached." : "This draw is no longer on sale."); return; }
    start(q, { title: data.series.title, total: coll.total, owned: coll.owned });
  }
  async function closeStage() { setJob(null); setCollVersion((v) => v + 1); await refresh(); }
  async function again(q: 1 | 10) {
    if (!data) return;
    const c = await api<Collection>(`/api/series/${data.series.slug}/collection`).catch(() => coll);
    if (c) start(q, { title: data.series.title, total: c.total, owned: c.owned });
  }

  async function craft(seriesSlug: string, c: Collection, p: Photo) {
    unlockAudio();
    try {
      const r = await api<{ photo: { id: string; number: number; title: string; rarity: Rarity; imageUrl: string }; seriesCompleted: boolean }>(
        `/api/series/${seriesSlug}/craft`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photoId: p.id }) },
      );
      setJobSeries({ title: c.series.title, total: c.total, owned: c.owned });
      setJob({ kind: "show", id: crypto.randomUUID(), card: { rarity: r.photo.rarity, photo: r.photo, badge: "Crafted", completed: r.seriesCompleted } });
    } catch (e) { toast((e as Error).message); }
  }
  function view(c: Collection, p: Photo) {
    if (!p.imageUrl) return;
    unlockAudio();
    const card: ShowCard = { rarity: p.rarity, photo: { id: p.id, number: p.number, title: p.title, imageUrl: p.imageUrl }, badge: `Owned ×${p.quantity}` };
    setJobSeries({ title: c.series.title, total: c.total, owned: c.owned });
    setJob({ kind: "show", id: crypto.randomUUID(), card });
  }

  const openCase = (slug: string) => { setCaseSlug(slug); setCreatorHandle(null); setTab("explore"); window.scrollTo({ top: 0 }); };
  const openCreator = (handle: string) => { setCreatorHandle(handle); setCaseSlug(null); setTab("explore"); window.scrollTo({ top: 0 }); };
  const backToList = () => { setCaseSlug(null); setCreatorHandle(null); };

  const labels = useMemo(() => ({ one: `Open again · ${eur(price(1))}`, ten: `×10 · ${eur(price(10))}` }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data]);
  const showBuy = tab === "explore" && !!data && !!caseSlug;

  return (
    <div className="layout">
      <aside className="rail">
        <div className="logo">Only<b>Case</b></div>
        <nav>
          {NAV.map((n) => (
            <button key={n.key} className={`nav-item${tab === n.key ? " active" : ""}`} onClick={() => { setTab(n.key); if (n.key === "explore") backToList(); }}>
              <svg className="i" viewBox="0 0 24 24"><path d={n.icon} /></svg><span>{n.label}</span>
            </button>
          ))}
        </nav>
        {showBuy && <button className="btn btn-primary rail-cta" disabled={!canBuy(1)} onClick={() => buy(1)}>+ Open a case</button>}
        <button className="nav-item sound" onClick={toggleSound}>{sound ? "🔊" : "🔇"}<span>Sound {sound ? "on" : "off"}</span></button>
        <button className="nav-item logout" onClick={onLogout}>⎋<span>Log out</span></button>
      </aside>

      <div className="content">
        <header className="topbar">
          <div className="logo">Only<b>Case</b></div>
          <div className="chips">
            {coll && tab === "explore" && caseSlug && <span className="chip shards">✦ {coll.shardBalance}</span>}
            <button className="chip" onClick={toggleSound} aria-label="Sound">{sound ? "🔊" : "🔇"}</button>
          </div>
        </header>

        <main>
          {tab === "explore" && (
            caseSlug ? (
              !data || !coll ? <p className="section note">Loading…</p> :
                <CasesView data={data} coll={coll} canBuy={canBuy} onBuy={buy} remaining={remaining} onBack={backToList} onCreator={openCreator} />
            ) : <ExploreView creatorHandle={creatorHandle} onOpenCase={openCase} onOpenCreator={openCreator} onBack={backToList} />
          )}
          {tab === "collection" && <CollectionsTab version={collVersion} onCraft={craft} onView={view} onExplore={() => { setTab("explore"); backToList(); }} />}
          {tab === "studio" && <StudioView toast={toast} onOpenCreator={openCreator} />}
          {tab === "profile" && <ProfileView toast={toast} onChanged={refresh} onLogout={onLogout} />}
          {tab === "fairness" && (fair ? <FairnessView fair={fair} stats={stats} onChange={refresh} toast={toast} /> : <p className="section note">Loading…</p>)}
        </main>
        <Footer />

        {showBuy && data && (
          <div className="buybar">
            <button className="btn btn-primary" disabled={!canBuy(1)} onClick={() => buy(1)}>Open · {eur(price(1))}</button>
            <button className="btn btn-gold" disabled={!canBuy(10)} onClick={() => buy(10)}>×10 · {eur(price(10))}</button>
          </div>
        )}
        <nav className="tabbar">
          {NAV.map((n) => (
            <button key={n.key} className={`tabbtn${tab === n.key ? " active" : ""}`} onClick={() => { setTab(n.key); if (n.key === "explore") backToList(); }}>
              <svg className="i" viewBox="0 0 24 24"><path d={n.icon} /></svg><span>{n.label}</span>
            </button>
          ))}
        </nav>
      </div>

      <aside className="side">{tab === "explore" && caseSlug && data && coll && <SideBoxes data={data} coll={coll} remaining={remaining} />}</aside>

      {job && (
        <Stage
          key={job.id} job={job} onClose={closeStage} onAgain={again}
          ctx={{ seriesTitle: jobSeries.title, total: jobSeries.total, ownedBefore: jobSeries.owned, pityCfg: data?.pity ?? { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 }, canBuy, labels }}
        />
      )}
      {msg && <div className="toast" role="status">{msg}</div>}
    </div>
  );
}

function PityBlock({ data }: { data: CaseData }) {
  const me = data.me;
  if (!me) return null;
  const legOn = data.pity.hard < PITY_DISABLED, rareOn = data.pity.rareEvery < PITY_DISABLED;
  if (!legOn && !rareOn) return <p className="note">No guarantee on this draw: every opening is independent.</p>;
  const rareLeft = me.rareGuaranteedIn;
  return (
    <div className="pity">
      {legOn && (
        <>
          <div className="kv"><span>🏆 Legendary in</span><b>{me.legendaryGuaranteedIn} {me.legendaryGuaranteedIn === 1 ? "opening" : "openings"}</b></div>
          <div className="bar gold"><i style={{ width: `${Math.min(100, (me.pity.sinceLegendary / data.pity.hard) * 100)}%` }} /></div>
        </>
      )}
      {rareOn && (
        <>
          <div className="kv"><span>⭐ Rare+ in</span><b className={rareLeft <= 1 ? "hot" : ""}>{rareLeft <= 1 ? "the next one!" : `${rareLeft} openings`}</b></div>
          <div className="bar"><i style={{ width: `${((data.pity.rareEvery - rareLeft) / data.pity.rareEvery) * 100}%` }} /></div>
        </>
      )}
      {legOn && (me.softPityActive
        ? <p className="soft">🔥 Soft pity active: {pct(me.nextLegendaryChance)} chance of a legendary on the next one!</p>
        : <p className="note">After {data.pity.softStart + 1} openings without a legendary, your odds go up with every opening.</p>)}
    </div>
  );
}

function CasesView({ data, coll, canBuy, onBuy, remaining, onBack, onCreator }: {
  data: CaseData; coll: Collection; canBuy: (q: 1 | 10) => boolean; onBuy: (q: 1 | 10) => void; remaining: number;
  onBack: () => void; onCreator: (handle: string) => void;
}) {
  const save = Math.round((1 - data.case.bundlePriceCents / (data.case.priceCents * 10)) * 100);
  const missing = coll.total - coll.owned;
  return (
    <>
      <section className="section hero-sec">
        <button className="auth-link" onClick={onBack}>← All draws</button>
        <div className="eyebrow">{data.series.title} collection</div>
        <h1>{data.case.name}</h1>
        <p className="by">by <button className="auth-link inline" onClick={() => onCreator(data.creator.handle)}>{data.creator.displayName}</button></p>
        {data.series.description && <p className="sub">{data.series.description}</p>}
        <p className="sub">
          {data.series.photoCount} photos to collect · {missing > 0 ? <b>{missing} missing</b> : <b>series complete 🎉</b>}.
          Every duplicate gives shards ✦ to craft the photo of your choice.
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
        {!data.case.active && <p className="warn">This draw is no longer on sale.</p>}
        {data.case.active && remaining < data.case.priceCents && <p className="warn">Weekly spending limit reached.</p>}
        <p className="note consent">By opening a case, you request immediate supply of the digital content and waive your right of withdrawal (<Link href="/legal/cgv">Terms of Sale</Link>). Random result, no monetary value (<Link href="/legal/jeu-responsable">odds</Link>). Payment simulated locally.</p>
      </section>

      <section className="section">
        <h2>Your odds</h2>
        <p className="sub">Advertised rates and actual rates, pity included.</p>
        <div className="rates">
          {data.rarities.map((r) => (
            <div key={r.rarity} className="rate-row" style={{ "--c": color(r.rarity) } as CSSProperties}>
              <span className="rname"><i className="dot" />{RARITY_LABEL[r.rarity]}</span>
              <div className="rbar"><i style={{ width: `${Math.max(2, r.consolidatedRate * 100)}%` }} /></div>
              <b>{pct(r.consolidatedRate)}</b>
              <small>{r.photoCount} {r.photoCount === 1 ? "photo" : "photos"}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="section pity-sec"><h2>Pity</h2><PityBlock data={data} /></section>
    </>
  );
}

function SideBoxes({ data, coll, remaining }: { data: CaseData; coll: Collection; remaining: number }) {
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
                <p className="note">Limit {eur(me.weeklySpendLimitCents)} · remaining {eur(Math.max(0, remaining))}</p>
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
      <div className="box"><h3>Pity</h3><PityBlock data={data} /></div>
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
      toast(bad ? `${bad} inconsistent draw${bad === 1 ? "" : "s"}!` : `Seed revealed: ${r.checked} draw${r.checked === 1 ? "" : "s"} verified ✓ (rarity and photo)`); setSeed(""); await onChange();
    } catch (e) { toast((e as Error).message); }
  }
  return (
    <>
      <section className="section">
        <h2>Provably fair draws</h2>
        <p className="sub">Every draw comes from an HMAC-SHA256 computation (server seed + your seed + draw number). The seed hash is published <b>before</b> your draws, then your client seed is chosen <b>after</b>: the server therefore cannot rig its seed for you. The seed is revealed on rotation so you can re-verify everything (rarity and photo).</p>
        <b>Active seed hash</b><div className="mono">{fair.activeSeedHash}</div>
        <div className="kv"><span>Next draw number</span><b>{fair.nextNonce}</b></div>
        <b>Your client seed</b>
        {!fair.clientSeedBound && <p className="soft">New server seed published: your client seed will be generated by your browser on your next opening (or choose it here now).</p>}
        <div className="row"><input type="text" value={seed} onChange={(e) => setSeed(e.target.value)} /><button className="btn btn-outline btn-sm" onClick={saveSeed}>Save</button></div>
        <div className="row" style={{ marginTop: 12 }}><button className="btn btn-primary btn-sm" onClick={rotate}>Reveal and renew the seed</button></div>
      </section>

      {stats && (
        <section className="section">
          <h2>Public statistics</h2>
          <p className="sub">{stats.totalOpenings} openings in total. Advertised, actual with pity, and observed.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Rarity</th><th>Advertised</th><th>Actual</th><th>Observed</th></tr></thead>
              <tbody>
                {stats.rarities.map((r) => (
                  <tr key={r.rarity}>
                    <td><i className="dot" style={{ "--c": color(r.rarity) } as CSSProperties} /> {RARITY_LABEL[r.rarity]}</td>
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
            <div className="note">{s.nextNonce} draws · hash</div><div className="mono">{s.hash}</div>
            <div className="note">seed</div><div className="mono">{s.seed}</div>
            <VerifyButton id={s.id} />
          </div>
        ))}
      </section>
    </>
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

