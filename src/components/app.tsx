"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { CollectionsTab } from "./explore";
import { ExploreView } from "./explore";
import { Footer } from "./footer";
import { setSoundEnabled, unlockAudio } from "./fx";
import { Pack } from "./pack";
import { ProfileView } from "./profile";
import { Stage, type Job } from "./stage";
import { StudioView } from "./studio";
import {
  api, eur, PITY_DISABLED, pct, randomClientSeed,
  type CaseData, type Collection, type Fairness, type OpenResult, type Photo, type PublicStats, type ShowCard, type TierFx,
} from "./types";

type Tab = "explore" | "collection" | "studio" | "fairness" | "profile";
const NAV: { key: Tab; label: string; icon: string }[] = [
  { key: "explore", label: "Explorer", icon: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" },
  { key: "collection", label: "Collection", icon: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" },
  { key: "studio", label: "Créateur", icon: "M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z" },
  { key: "fairness", label: "Équité", icon: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4" },
  { key: "profile", label: "Profil", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7" },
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const toTop = () => { window.scrollTo({ top: 0 }); scrollRef.current?.scrollTo({ top: 0 }); };
  const [me, setMe] = useState<{ username: string; email: string } | null>(null);
  useEffect(() => { fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m) => m && setMe({ username: m.username, email: m.email })).catch(() => {}); }, []);

  useEffect(() => {
    queueMicrotask(() => { try { setSound(localStorage.getItem("oc-sound") !== "0"); } catch { /* ignoré */ } });
  }, []);
  useEffect(() => { setSoundEnabled(sound); }, [sound]);
  const toggleSound = () => {
    setSound((s) => { try { localStorage.setItem("oc-sound", s ? "0" : "1"); } catch { /* ignoré */ } return !s; });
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
    // Après une rotation, la graine client est choisie ici, par le navigateur, une fois le nouveau hash publié.
    const promise = open().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return open();
    });
    promise.then(() => { setCollVersion((v) => v + 1); return refresh(); }, () => {}); // met à jour limite, éclats et pitié derrière l'écran d'ouverture
    setJob({ kind: "open", id: crypto.randomUUID(), quantity: q, promise });
  }
  function buy(q: 1 | 10) {
    if (!data || !coll) return;
    if (!canBuy(q)) { toast(data.case.active ? "Limite de dépense hebdomadaire atteinte." : "Ce tirage n'est plus en vente."); return; }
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
      const r = await api<{ photo: { id: string; number: number; title: string; tier: TierFx; imageUrl: string }; seriesCompleted: boolean }>(
        `/api/series/${seriesSlug}/craft`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photoId: p.id }) },
      );
      setJobSeries({ title: c.series.title, total: c.total, owned: c.owned });
      setJob({ kind: "show", id: crypto.randomUUID(), card: { tier: r.photo.tier, photo: r.photo, badge: "Fabriquée", completed: r.seriesCompleted } });
    } catch (e) { toast((e as Error).message); }
  }
  function view(c: Collection, p: Photo) {
    if (!p.imageUrl) return;
    unlockAudio();
    const t = c.tiers.findIndex((x) => x.key === p.rarity);
    const ref = c.tiers[Math.max(0, t)];
    const level = c.tiers.length <= 1 ? 0 : Math.round((Math.max(0, t) * 4) / (c.tiers.length - 1));
    const card: ShowCard = { tier: { ...ref, level, index: Math.max(0, t) }, photo: { id: p.id, number: p.number, title: p.title, imageUrl: p.imageUrl }, badge: `Possédée ×${p.quantity}` };
    setJobSeries({ title: c.series.title, total: c.total, owned: c.owned });
    setJob({ kind: "show", id: crypto.randomUUID(), card });
  }

  const openCase = (slug: string) => { setCaseSlug(slug); setCreatorHandle(null); setTab("explore"); toTop(); };
  const openCreator = (handle: string) => { setCreatorHandle(handle); setCaseSlug(null); setTab("explore"); toTop(); };
  const backToList = () => { setCaseSlug(null); setCreatorHandle(null); };

  const labels = useMemo(() => ({ one: `Rouvrir · ${eur(price(1))}`, ten: `×10 · ${eur(price(10))}` }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data]);
  const showBuy = tab === "explore" && !!data && !!caseSlug;
  const pageTitle = { explore: caseSlug && data ? data.case.name : creatorHandle ? "Créateur" : "Explorer", collection: "Ma collection", studio: "Espace créateur", fairness: "Équité & tirage vérifiable", profile: "Mon profil" }[tab];
  const crumb = tab === "explore" && caseSlug && data ? `par ${data.creator.displayName}` : tab === "explore" && creatorHandle ? `@${creatorHandle}` : null;

  return (
    <div className="layout">
      <aside className="rail">
        <div className="logo">Only<b>Case</b></div>
        <nav>
          {NAV.map((n) => (
            <button key={n.key} className={`nav-item${tab === n.key ? " active" : ""}`} onClick={() => { setTab(n.key); if (n.key === "explore") backToList(); toTop(); }}>
              <svg className="i" viewBox="0 0 24 24"><path d={n.icon} /></svg><span>{n.label}</span>
            </button>
          ))}
        </nav>
        <div className="rail-foot">
          <button className="nav-item sound" onClick={toggleSound}>{sound ? "🔊" : "🔇"}<span>Son {sound ? "activé" : "coupé"}</span></button>
          {me && (
            <div className="usercard">
              <div className="avatar sm">{me.username.slice(0, 2).toUpperCase()}</div>
              <div className="who"><b>@{me.username}</b><small>{me.email}</small></div>
              <button className="iconbtn" onClick={onLogout} title="Se déconnecter" aria-label="Se déconnecter">⎋</button>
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
            {showBuy && <button className="btn btn-primary btn-sm desktop-only" disabled={!canBuy(1)} onClick={() => buy(1)}>+ Ouvrir · {eur(price(1))}</button>}
            <button className="chip mobile-only" onClick={toggleSound} aria-label="Son">{sound ? "🔊" : "🔇"}</button>
          </div>
        </header>

        <div className="scroll" ref={scrollRef}>
        <main>
          {tab === "explore" && (
            caseSlug ? (
              !data || !coll ? <p className="section note">Chargement…</p> :
                <CasesView data={data} coll={coll} canBuy={canBuy} onBuy={buy} remaining={remaining} onBack={backToList} onCreator={openCreator} />
            ) : <ExploreView creatorHandle={creatorHandle} onOpenCase={openCase} onOpenCreator={openCreator} onBack={backToList} />
          )}
          {tab === "collection" && <CollectionsTab version={collVersion} onCraft={craft} onView={view} onExplore={() => { setTab("explore"); backToList(); }} />}
          {tab === "studio" && <StudioView toast={toast} onOpenCreator={openCreator} />}
          {tab === "profile" && <ProfileView toast={toast} onChanged={refresh} onLogout={onLogout} />}
          {tab === "fairness" && (fair ? <FairnessView fair={fair} stats={stats} onChange={refresh} toast={toast} /> : <p className="section note">Chargement…</p>)}
        </main>
        <Footer />
        </div>

        {showBuy && data && (
          <div className="buybar">
            <button className="btn btn-primary" disabled={!canBuy(1)} onClick={() => buy(1)}>Ouvrir · {eur(price(1))}</button>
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

      {job && (
        <Stage
          key={job.id} job={job} onClose={closeStage} onAgain={again}
          ctx={{ seriesTitle: jobSeries.title, total: jobSeries.total, ownedBefore: jobSeries.owned, pityCfg: data?.pity ?? { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 }, canBuy, labels, topLabel: data?.topTier.label, guaranteeLabel: data?.guaranteeTier.label }}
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
  if (!legOn && !rareOn) return <p className="note">Pas de garantie sur ce tirage : chaque ouverture est indépendante.</p>;
  const rareLeft = me.rareGuaranteedIn;
  return (
    <div className="pity">
      {legOn && (
        <>
          <div className="kv"><span>🏆 {data.topTier.label} dans</span><b>{me.legendaryGuaranteedIn} ouvertures</b></div>
          <div className="bar gold"><i style={{ width: `${Math.min(100, (me.pity.sinceLegendary / data.pity.hard) * 100)}%` }} /></div>
        </>
      )}
      {rareOn && (
        <>
          <div className="kv"><span>⭐ {data.guaranteeTier.label} ou mieux dans</span><b className={rareLeft <= 1 ? "hot" : ""}>{rareLeft <= 1 ? "la prochaine !" : `${rareLeft} ouvertures`}</b></div>
          <div className="bar"><i style={{ width: `${((data.pity.rareEvery - rareLeft) / data.pity.rareEvery) * 100}%` }} /></div>
        </>
      )}
      {legOn && (me.softPityActive
        ? <p className="soft">🔥 Pitié douce active : {pct(me.nextLegendaryChance)} de « {data.topTier.label} » à la prochaine !</p>
        : <p className="note">Dès {data.pity.softStart + 1} ouvertures sans « {data.topTier.label} », tes chances montent à chaque ouverture.</p>)}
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
    <div className="case-page">
      <section className="section hero-sec">
        <button className="auth-link" onClick={onBack}>← Tous les tirages</button>
        <div className="eyebrow">Collection {data.series.title}</div>
        <h1>{data.case.name}</h1>
        <p className="by">par <button className="auth-link inline" onClick={() => onCreator(data.creator.handle)}>{data.creator.displayName}</button></p>
        {data.series.description && <p className="sub">{data.series.description}</p>}
        <p className="sub">
          {data.series.photoCount} photos à collectionner · {missing > 0 ? <b>{missing} manquante{missing > 1 ? "s" : ""}</b> : <b>série complète 🎉</b>}.
          Chaque doublon donne des éclats ✦ pour fabriquer la photo de ton choix.
        </p>
        <div className="case-hero" onClick={() => canBuy(1) && onBuy(1)} role="button" tabIndex={0}
          onKeyDown={(e) => e.key === "Enter" && canBuy(1) && onBuy(1)} aria-label="Ouvrir une case">
          <Pack title={data.series.title} />
          <span className="tap">Touche pour ouvrir</span>
        </div>
        <div className="buy-row">
          <button className="btn btn-primary" disabled={!canBuy(1)} onClick={() => onBuy(1)}>Ouvrir · {eur(data.case.priceCents)}</button>
          <button className="btn btn-gold" disabled={!canBuy(10)} onClick={() => onBuy(10)}>
            ×10 · {eur(data.case.bundlePriceCents)}{save > 0 && <small> −{save} %</small>}
          </button>
        </div>
        {!data.case.active && <p className="warn">Ce tirage n’est plus en vente.</p>}
        {data.case.active && remaining < data.case.priceCents && <p className="warn">Limite de dépense hebdomadaire atteinte.</p>}
        <p className="note consent">En ouvrant une case, tu demandes la fourniture immédiate du contenu numérique et tu renonces à ton droit de rétractation (<Link href="/legal/cgv">CGV</Link>). Résultat aléatoire, aucune valeur monétaire (<Link href="/legal/jeu-responsable">probabilités</Link>). Paiement simulé en local.</p>
      </section>

      <div className="case-col">
      <section className="section">
        <h2>Tes chances</h2>
        <p className="sub">Taux annoncés et taux réels, pitié comprise.</p>
        <div className="rates">
          {data.rarities.map((r) => (
            <div key={r.key} className="rate-row" style={{ "--c": r.color } as CSSProperties}>
              <span className="rname"><i className="dot" />{r.label}</span>
              <div className="rbar"><i style={{ width: `${Math.max(2, r.consolidatedRate * 100)}%` }} /></div>
              <b>{pct(r.consolidatedRate)}</b>
              <small>{r.photoCount} photo{r.photoCount > 1 ? "s" : ""}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="section pity-sec"><h2>Pitié</h2><PityBlock data={data} /></section>
      <div className="side-boxes"><SideBoxes data={data} coll={coll} remaining={remaining} /></div>
      </div>
    </div>
  );
}

function SideBoxes({ data, coll, remaining }: { data: CaseData; coll: Collection; remaining: number }) {
  const me = data.me;
  return (
    <>
      <div className="box">
        <h3>Portefeuille</h3>
        <div className="kv"><span>Éclats</span><b className="shards">✦ {coll.shardBalance}</b></div>
        {me && (
          <>
            <div className="kv"><span>Dépensé sur 7 jours</span><b>{eur(me.weeklySpentCents)}</b></div>
            {me.weeklySpendLimitCents != null && (
              <>
                <div className="bar"><i style={{ width: `${Math.min(100, (me.weeklySpentCents / me.weeklySpendLimitCents) * 100)}%` }} /></div>
                <p className="note">Limite {eur(me.weeklySpendLimitCents)} · reste {eur(Math.max(0, remaining))}</p>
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
      toast("Graine client mise à jour"); await onChange();
    } catch (e) { toast((e as Error).message); }
  }
  async function rotate() {
    try {
      const r = await api<{ checked: number; mismatches: unknown[]; photoMismatches: unknown[] }>("/api/fairness/rotate", { method: "POST" });
      const bad = r.mismatches.length + r.photoMismatches.length;
      toast(bad ? `${bad} tirage(s) incohérent(s) !` : `Graine révélée : ${r.checked} tirage(s) vérifié(s) ✓ (rareté et photo)`); setSeed(""); await onChange();
    } catch (e) { toast((e as Error).message); }
  }
  return (
    <div className="page-grid">
      <section className="section">
        <h2>Tirage vérifiable</h2>
        <p className="sub">Chaque tirage vient d’un calcul HMAC-SHA256 (graine serveur + ta graine + n° de tirage). Le hash de la graine est publié <b>avant</b> tes tirages, puis ta graine client est choisie <b>après</b> : le serveur ne peut donc pas truquer sa graine pour toi. La graine est révélée à la rotation pour que tu puisses tout revérifier (rareté et photo).</p>
        <b>Hash de la graine active</b><div className="mono">{fair.activeSeedHash}</div>
        <div className="kv"><span>Prochain n° de tirage</span><b>{fair.nextNonce}</b></div>
        <b>Ta graine client</b>
        {!fair.clientSeedBound && <p className="soft">Nouvelle graine serveur publiée : ta graine client sera générée par ton navigateur à ta prochaine ouverture (ou choisis-la ici maintenant).</p>}
        <div className="row"><input type="text" value={seed} onChange={(e) => setSeed(e.target.value)} /><button className="btn btn-outline btn-sm" onClick={saveSeed}>Enregistrer</button></div>
        <div className="row" style={{ marginTop: 12 }}><button className="btn btn-primary btn-sm" onClick={rotate}>Révéler et renouveler la graine</button></div>
      </section>

      {stats && (
        <section className="section">
          <h2>Statistiques publiques</h2>
          <p className="sub">{stats.totalOpenings} ouvertures au total. Annoncé, réel avec pitié, et observé.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Rareté</th><th>Annoncé</th><th>Réel</th><th>Observé</th></tr></thead>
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
        <h2>Graines révélées</h2>
        {fair.revealedSeeds.length === 0 && <p className="note">Aucune pour l’instant.</p>}
        {fair.revealedSeeds.map((s) => (
          <div key={s.id}>
            <div className="note">{s.nextNonce} tirages · hash</div><div className="mono">{s.hash}</div>
            <div className="note">graine</div><div className="mono">{s.seed}</div>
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
  return <div className="row"><button className="btn btn-outline btn-sm" onClick={run}>Vérifier</button>{out && <span className="note">{out}</span>}</div>;
}

