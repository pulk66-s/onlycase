"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type HistoryItem, type MarketCase, type Profile, type RecoCase, type RecoReason } from "../types";
import { eur } from "../lab/shared";
import { BoxPage } from "./box";
import { Barcode, BoxFront, boxOf, Spine } from "./parts";
import { clean, hash, hrefOf, parseRoute, rental, type Job, type Route } from "./shared";
import { Shelf } from "./shelf";
import { Vcr } from "./vcr";
import { creditedOr } from "@/lib/draw/duplicates";

const NAV: { route: Route; label: string; on: Route["v"][] }[] = [
  { route: { v: "store" }, label: "Rayons", on: ["store", "box"] },
  { route: { v: "shelf", slug: null }, label: "Mon étagère", on: ["shelf"] },
  { route: { v: "card" }, label: "Ma carte", on: ["card"] },
];

/** Member number printed on the card: stable per account, never the raw id. */
const memberNo = (username: string) => String(hash(username) % 100000000).padStart(8, "0").replace(/(\d{4})(\d{4})/, "$1 $2");

/** The Vidéoclub: OnlyCase as a 90s neighbourhood rental store. Cases are tape boxes, opening one plays it in the VCR, the collection is the shelf at home. */
export function Videoclub() {
  const [route, setRoute] = useState<Route>({ v: "store" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [waiver, setWaiver] = useState<Job | null>(null);
  /** Bumped after each rental, so screens reload what changed (collection, pity, shards). */
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const sync = () => setRoute(parseRoute(location.hash));
    queueMicrotask(sync);
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [route]);

  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);

  if (me === null) return <div className="vc vc-loading" aria-busy="true" />;
  if (me === "out") return <div className="vc"><Door onIn={loadMe} /></div>;

  const play = (j: Omit<Job, "id">) => {
    const next = { ...j, id: crypto.randomUUID() };
    if (j.kind === "open" && !me.withdrawalWaived) setWaiver(next); else setJob(next);
  };
  const finish = () => { setJob(null); setVersion((v) => v + 1); void loadMe(); };

  return (
    <div className="vc">
      <header className="vc-top">
        <a className="vc-sign" href={hrefOf({ v: "store" })} aria-label="OnlyCase Vidéoclub, les rayons">
          <span className="vc-neon">Vidéo</span>
          <span className="vc-neon-club">club</span>
        </a>
        <nav className="vc-nav" aria-label="Vidéoclub">
          {NAV.map((n) => (
            <a key={n.label} href={hrefOf(n.route)} aria-current={n.on.includes(route.v) ? "page" : undefined}>{n.label}</a>
          ))}
        </nav>
        <a className="vc-member" href={hrefOf({ v: "card" })}>
          <span>Carte n° {memberNo(me.username)}</span>
          <b>{me.stats.shards} éclats</b>
        </a>
      </header>

      <main className="vc-main">
        {route.v === "store" && <Store />}
        {route.v === "box" && <BoxPage key={route.slug} slug={route.slug} me={me} version={version} onPlay={play} />}
        {route.v === "shelf" && <Shelf slug={route.slug} version={version} onCraft={play} />}
        {route.v === "card" && <Card me={me} />}
      </main>

      <footer className="vc-foot">
        <p className="vc-foot-motto">Soyez sympa, rembobinez.</p>
        <p className="vc-foot-links">
          <span className="vc-18">18</span>
          <Link href="/legal/jeu-responsable">Jeu responsable</Link>
          <Link href="/legal/jeu-responsable">Probabilités</Link>
          <Link href="/legal/cgv">CGV</Link>
          <Link href="/">Revenir à l&apos;app actuelle</Link>
        </p>
      </footer>

      {waiver && <Waiver onCancel={() => setWaiver(null)} onOk={() => { const j = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); setJob(j); }} />}
      {job && (
        <Vcr
          key={job.id}
          job={job}
          onClose={finish}
          onAgain={() => { setVersion((v) => v + 1); setJob({ ...job, id: crypto.randomUUID() }); }}
          onShelf={() => { finish(); location.hash = hrefOf({ v: "shelf", slug: job.seriesSlug }); }}
        />
      )}
    </div>
  );
}

/* ---------- Signed out: the shop door ---------- */

function Door({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  return (
    <div className="vc-door">
      <div className="vc-door-sign" aria-hidden="true">
        <span className="vc-neon">Vidéo</span>
        <span className="vc-neon-club">club</span>
      </div>
      <div className="vc-door-glass">
        <p className="vc-door-hours">Ouvert 7 jours sur 7<br />jusqu&apos;à 22 h</p>
        <h1>Réservé aux membres</h1>
        <p className="vc-door-18"><span className="vc-18">18</span> Interdit aux moins de 18 ans</p>
        <div className="vc-door-actions">
          <button className="vc-btn vc-btn-hot" disabled={busy} onClick={enter}>Prendre une carte<small>compte de test local</small></button>
          <Link className="vc-btn" href="/">Se connecter</Link>
        </div>
      </div>
    </div>
  );
}

/* ---------- The store: the boss's picks face-out, then one aisle per creator ---------- */

/** What the boss wrote on the card stuck under a recommended box. */
const NOTE: Record<RecoReason["kind"], (r: RecoReason) => string> = {
  continue: (r) => (r.kind === "continue" ? `Plus que ${r.total - r.owned} et t'as tout !` : ""),
  creator: (r) => (r.kind === "creator" ? `Tu aimes ${clean(r.displayName)}, prends ça` : ""),
  trending: () => "Ça sort beaucoup en ce moment",
  new: () => "Arrivage de la semaine",
};
const STICKER: Record<RecoReason["kind"], string> = { continue: "À finir", creator: "Coup de cœur", trending: "Top location", new: "Nouveauté" };

function Store() {
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [reco, setReco] = useState<RecoCase[]>([]);
  const [q, setQ] = useState("");

  useEffect(() => {
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => {});
  }, []);

  const aisles = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const by = new Map<string, { name: string; cases: MarketCase[] }>();
    for (const c of cases ?? []) {
      if (needle && !`${c.series.title} ${c.name} ${c.creator.displayName}`.toLowerCase().includes(needle)) continue;
      const a = by.get(c.creator.handle) ?? { name: clean(c.creator.displayName), cases: [] };
      a.cases.push(c);
      by.set(c.creator.handle, a);
    }
    return [...by.entries()];
  }, [cases, q]);
  const reasons = useMemo(() => new Map(reco.map((r) => [r.slug, r.reason])), [reco]);

  if (!cases) return <p className="vc-wait">Le patron lève le rideau…</p>;

  return (
    <div className="vc-store">
      {reco.length > 0 && !q && (
        <section className="vc-picks" aria-labelledby="vc-picks-title">
          <h1 id="vc-picks-title" className="vc-placard">Le choix du patron</h1>
          <ul className="vc-picks-row">
            {reco.map((c) => (
              <li key={c.slug}>
                <a href={hrefOf({ v: "box", slug: c.slug })} className="vc-pick">
                  <BoxFront b={boxOf(c)}><span className="vc-sticker">{STICKER[c.reason.kind]}</span></BoxFront>
                  <span className="vc-handnote">{NOTE[c.reason.kind](c.reason)}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="vc-aisle-bar">
        <h2 className="vc-placard vc-placard-yellow">Tous les rayons</h2>
        <label className="vc-search">
          <span>Chercher un titre</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="fromages, nuages, pigeons…" />
        </label>
        <nav className="vc-aisle-index" aria-label="Rayons">
          {aisles.map(([handle, a], i) => (
            <button key={handle} type="button" onClick={() => document.getElementById(`vc-aisle-${handle}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              <b>{String(i + 1).padStart(2, "0")}</b>{a.name}
            </button>
          ))}
        </nav>
      </div>

      {aisles.length === 0 && <p className="vc-wait">Pas ce titre en rayon. Demandez au comptoir.</p>}
      {aisles.map(([handle, a], i) => (
        <section key={handle} id={`vc-aisle-${handle}`} className="vc-aisle" aria-label={`Rayon ${a.name}`}>
          <header className="vc-aisle-head">
            <span className="vc-aisle-no">Rayon {String(i + 1).padStart(2, "0")}</span>
            <h3>{a.name}</h3>
            <span className="vc-aisle-count">{a.cases.length} {a.cases.length > 1 ? "cassettes" : "cassette"}</span>
          </header>
          <ul className="vc-shelf">
            {a.cases.map((c) => {
              const r = reasons.get(c.slug);
              return (
                <li key={c.slug}>
                  <a href={hrefOf({ v: "box", slug: c.slug })} aria-label={`${c.name}, ${eur(c.priceCents)}`}>
                    <Spine b={boxOf(c)} price={eur(c.priceCents)} sticker={r ? STICKER[r.kind] : undefined} />
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* ---------- The member card and the rental log ---------- */

type Line = HistoryItem & { caseName: string };

function Card({ me }: { me: Profile }) {
  const [rows, setRows] = useState<Line[] | null>(null);
  useEffect(() => { api<{ openings: Line[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, []);
  const s = me.stats;
  const limit = me.weeklySpendLimitCents;
  const no = memberNo(me.username);
  const paused = me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date();

  return (
    <div className="vc-cardpage">
      <section className="vc-cardrow">
        <div className="vc-mcard" aria-label="Carte de membre">
          <div className="vc-mcard-head">
            <span className="vc-neon vc-neon-mini">Vidéo</span><span className="vc-neon-club vc-neon-mini">club</span>
            <span className="vc-mcard-kind">Carte de membre</span>
          </div>
          <div className="vc-mcard-body">
            <div className="vc-mcard-photo" aria-hidden="true">{me.username.replace(/^dev_/, "").slice(0, 2).toUpperCase()}</div>
            <dl>
              <div><dt>Nom</dt><dd>@{me.username}</dd></div>
              <div><dt>N°</dt><dd>{no}</dd></div>
              <div><dt>Membre depuis</dt><dd>{new Date(me.memberSince).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })}</dd></div>
            </dl>
          </div>
          <Barcode seed={hash(me.username)} digits={no.replace(" ", "")} />
          <span className="vc-laminate" aria-hidden="true" />
        </div>

        <dl className="vc-tally">
          <div><dt>Cassettes louées</dt><dd>{s.openings}</dd></div>
          <div><dt>Titres différents</dt><dd>{s.distinctPhotos}<small>/{s.totalPhotos}</small></dd></div>
          <div><dt>Séries complètes</dt><dd>{s.completedSeries}</dd></div>
          <div><dt>Éclats</dt><dd>{s.shards}</dd></div>
          <div><dt>Dépensé en tout</dt><dd>{eur(s.totalSpentCents)}</dd></div>
          {s.bestRarity && <div><dt>Plus belle photo</dt><dd style={{ color: s.bestRarity.color }}>{s.bestRarity.label}</dd></div>}
        </dl>
      </section>

      <section className="vc-limit" aria-label="Cette semaine">
        <p><b>Cette semaine</b> {eur(me.weeklySpentCents)}{limit != null ? ` sur ${eur(limit)}` : ", sans plafond"}</p>
        {limit != null && <div className="vc-limit-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (me.weeklySpentCents / Math.max(1, limit)) * 100)}%` }} /></div>}
        {paused && <p className="vc-paused">Carte suspendue à votre demande jusqu&apos;au {new Date(me.selfExcludedUntil!).toLocaleDateString("fr-FR")}.</p>}
        <p className="vc-limit-links"><Link href="/">Régler un plafond, faire une pause</Link> <Link href="/legal/jeu-responsable">Jeu responsable</Link></p>
      </section>

      <section className="vc-log" aria-labelledby="vc-log-title">
        <header className="vc-log-head">
          <h1 id="vc-log-title">Fiche de location</h1>
          <span>Membre {no}</span>
        </header>
        <div className="vc-log-scroll">
          <table>
            <thead><tr><th scope="col">Sortie</th><th scope="col">Titre</th><th scope="col">Photo</th><th scope="col">Rareté</th><th scope="col">Retour</th></tr></thead>
            <tbody>
              {(rows ?? []).map((r, i) => (
                <tr key={r.id}>
                  <td><span className="vc-stamp" style={{ "--r": `${((hash(r.id) % 9) - 4) * 0.8}deg` } as React.CSSProperties}>{rental.format(new Date(r.at))}</span></td>
                  <td>{r.caseName}{r.bundle > 1 && <small> · coffret</small>}</td>
                  <td>N° {String(r.photo.number).padStart(2, "0")} {r.photo.title}</td>
                  <td><i className="vc-dot" style={{ background: r.rarity.color }} />{r.rarity.label}</td>
                  <td className={r.isNew ? "vc-new" : ""}>{r.isNew ? "Gardée" : creditedOr(r, (n) => `Double +${n}`, "Double")}{i === 0 && <span className="vc-tick" aria-hidden="true" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows && rows.length === 0 && <p className="vc-wait">Aucune location pour l&apos;instant.</p>}
        {!rows && <p className="vc-wait">On sort la fiche…</p>}
      </section>
    </div>
  );
}

/* ---------- Withdrawal waiver (required before the first paid rental) ---------- */

function Waiver({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  const ok = async () => {
    setBusy(true);
    try { await api("/api/me/withdrawal-waiver", { method: "POST" }); onOk(); } catch { setBusy(false); }
  };
  return (
    <div className="vc-modal-wrap" role="dialog" aria-modal="true" aria-labelledby="vc-waiver-title">
      <div className="vc-contract">
        <p className="vc-contract-kicker">Contrat de location · exemplaire client</p>
        <h2 id="vc-waiver-title">Avant votre première location</h2>
        <p>La photo vous est livrée dès que la cassette est lue. Pour la recevoir tout de suite, la loi vous demande de renoncer au délai de rétractation de 14 jours.</p>
        <label className="vc-contract-check">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
        </label>
        <div className="vc-contract-actions">
          <button className="vc-btn" onClick={onCancel}>Annuler</button>
          <button className="vc-btn vc-btn-hot" disabled={!ticked || busy} onClick={ok}>Signer et louer</button>
        </div>
      </div>
    </div>
  );
}
