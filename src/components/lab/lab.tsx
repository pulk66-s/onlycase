"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, PITY_DISABLED, type CaseData, type Collection, type CraftCase, type HistoryItem, type MarketCase, type Profile, type RecoCase, type RecoReason } from "../types";
import { Darkroom, type Job } from "./darkroom";
import { ContactSheet, Sheets } from "./sheets";
import { eur, frameNo, hrefOf, Mark, parseRoute, pct, type Route } from "./shared";
import { creditedOr } from "@/lib/draw/duplicates";

const NAV: { route: Route; label: string; key: Route["v"][] }[] = [
  { route: { v: "rolls" }, label: "Bobines", key: ["rolls", "roll"] },
  { route: { v: "sheets", slug: null }, label: "Planches", key: ["sheets"] },
  { route: { v: "log" }, label: "Carnet", key: ["log"] },
];

/** The Labo: OnlyCase as a photo lab. Cases are rolls of film, opening one develops a print, the collection is a set of contact sheets. */
export function Lab() {
  const [route, setRoute] = useState<Route>({ v: "rolls" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [waiver, setWaiver] = useState<Job | null>(null);
  /** Bumped after each development, so screens reload what changed (collection, pity, shards). */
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

  if (me === null) return <div className="lab lab-loading" aria-busy="true" />;
  if (me === "out") return <div className="lab"><Door onIn={loadMe} /></div>;

  const develop = (j: Omit<Job, "id">) => {
    const next = { ...j, id: crypto.randomUUID() };
    if (j.kind === "open" && !me.withdrawalWaived) setWaiver(next); else setJob(next);
  };
  const finish = () => { setJob(null); setVersion((v) => v + 1); void loadMe(); };

  return (
    <div className="lab">
      <header className="lab-top">
        <a className="lab-logo" href={hrefOf({ v: "rolls" })} aria-label="OnlyCase, accueil du labo">ONLYCASE<sup>400</sup></a>
        <nav className="lab-nav" aria-label="Labo">
          {NAV.map((n) => {
            const on = n.key.includes(route.v);
            return (
              <a key={n.label} href={hrefOf(n.route)} aria-current={on ? "page" : undefined}>
                {n.label}{on && <Mark tone="wax" />}
              </a>
            );
          })}
        </nav>
        <p className="lab-meter">
          <span>@{me.username}</span>
          <span><b>{me.stats.shards}</b> éclats</span>
        </p>
      </header>

      <main className="lab-main">
        {route.v === "rolls" && <Rolls />}
        {route.v === "roll" && <Roll key={route.slug} slug={route.slug} me={me} version={version} onDevelop={develop} />}
        {route.v === "sheets" && <Sheets slug={route.slug} version={version} onCraft={(k: CraftCase, c: Collection) => develop({ kind: "craft", slug: k.slug, quantity: 1, seriesSlug: c.series.slug, seriesTitle: c.series.title, caseName: k.name })} />}
        {route.v === "log" && <Log me={me} />}
      </main>

      <footer className="lab-foot">
        <span>18+</span>
        <Link href="/legal/jeu-responsable">Jeu responsable</Link>
        <Link href="/legal/cgv">CGV</Link>
        <Link href="/">Revenir à l&apos;app actuelle</Link>
        <span className="lab-foot-edge" aria-hidden="true">ONLYCASE 400 ▸ 36 POSES ▸ LOT 2026-10</span>
      </footer>

      {waiver && <Waiver onCancel={() => setWaiver(null)} onOk={() => { const j = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); setJob(j); }} />}
      {job && (
        <Darkroom
          key={job.id}
          job={job}
          onClose={finish}
          onAgain={() => { setVersion((v) => v + 1); setJob({ ...job, id: crypto.randomUUID() }); }}
          onSheets={() => { finish(); location.hash = hrefOf({ v: "sheets", slug: job.seriesSlug }); }}
        />
      )}
    </div>
  );
}

/* ---------- Signed out ---------- */

function Door({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  return (
    <div className="door">
      <div className="door-sign"><span className="door-lamp" aria-hidden="true" /><span>Labo occupé</span></div>
      <h1 className="display door-title">Entrez sans allumer.</h1>
      <div className="door-actions">
        <button className="btn-develop" disabled={busy} onClick={enter}><span>Entrer</span><small>compte de test local</small></button>
        <Link className="btn-line" href="/">Se connecter</Link>
      </div>
    </div>
  );
}

/* ---------- Rolls (the catalogue) ---------- */

/** What a creator's roll says in grease pencil when it was picked for the viewer. */
const NOTE: Record<RecoReason["kind"], (r: RecoReason) => string> = {
  continue: (r) => (r.kind === "continue" ? `${r.owned}/${r.total}, à finir` : ""),
  creator: () => "tu suis",
  trending: () => "ça tourne",
  new: () => "frais",
};

function Rolls() {
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [reco, setReco] = useState<Record<string, RecoReason>>({});
  const [who, setWho] = useState<string | null>(null);

  useEffect(() => {
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended")
      .then((r) => setReco(Object.fromEntries(r.recommendations.map((c) => [c.slug, c.reason])))).catch(() => {});
  }, []);

  if (!cases) return <p className="lab-wait">Chargement des bobines</p>;
  const creators = [...new Map(cases.map((c) => [c.creator.handle, c.creator.displayName])).entries()];
  const list = who ? cases.filter((c) => c.creator.handle === who) : cases;

  return (
    <section>
      <header className="page-head">
        <h1 className="display">Bobines</h1>
        <p className="kicker">{list.length} en rayon</p>
      </header>
      <div className="who" role="group" aria-label="Créateurs">
        <button aria-pressed={who === null} onClick={() => setWho(null)}>Tous{who === null && <Mark />}</button>
        {creators.map(([handle, name]) => (
          <button key={handle} aria-pressed={who === handle} onClick={() => setWho(handle)}>{name.replace(/^\[Bot\]\s*/, "")}{who === handle && <Mark />}</button>
        ))}
      </div>
      <ol className="rolls">
        {list.map((c, i) => <RollStrip key={c.slug} c={c} n={i + 1} reason={reco[c.slug]} />)}
      </ol>
    </section>
  );
}

function RollStrip({ c, n, reason }: { c: MarketCase; n: number; reason?: RecoReason }) {
  const notches = c.tiers.flatMap((t) => Array.from({ length: t.count }, () => t.color));
  const total = c.series.photoCount;
  const shown = Math.min(total, 10);
  return (
    <li className="roll" style={{ "--i": n } as React.CSSProperties}>
      <a href={hrefOf({ v: "roll", slug: c.slug })}>
        <div className="roll-label">
          <span className="roll-no">{frameNo(n)}</span>
          <h2 className="roll-title">{c.series.title}</h2>
          <span className="roll-by">{c.creator.displayName}</span>
          <span className="roll-price">{eur(c.priceCents)}</span>
          {reason && <span className="grease">{NOTE[reason.kind](reason)}</span>}
        </div>
        <div className="film">
          <div className="film-frames">
            <div className="frame frame-cover">
              {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" loading="lazy" draggable={false} /> : null}
              <span className="frame-n">01</span>
              <span className="leak" aria-hidden="true" />
            </div>
            {Array.from({ length: shown - 1 }, (_, i) => (
              <div className="frame frame-dark" key={i} aria-hidden="true">
                <span className="frame-n">{frameNo(i + 2)}</span>
                <i style={{ background: notches[i + 1] ?? "transparent" }} />
              </div>
            ))}
            {total > shown && <div className="frame frame-more" aria-hidden="true">+{total - shown}</div>}
          </div>
          <p className="film-edge" aria-hidden="true">
            {c.name} ▸ {total} poses ▸ {c.tiers.map((t) => `${t.count} ${t.label}`).join("   ")}
          </p>
        </div>
      </a>
    </li>
  );
}

/* ---------- One roll (a case) ---------- */

function Roll({ slug, me, version, onDevelop }: { slug: string; me: Profile; version: number; onDevelop: (j: Omit<Job, "id">) => void }) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, version]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);

  if (err) return <p className="lab-wait">{err}</p>;
  if (!d) return <p className="lab-wait">Chargement de la bobine</p>;

  const blocked = !d.case.active || !!me.selfExcludedUntil;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const job = (quantity: 1 | 10) => onDevelop({ kind: "open", slug: d.case.slug, quantity, seriesSlug: d.series.slug, seriesTitle: d.series.title, caseName: d.case.name });

  return (
    <article className="roll-page">
      <a className="back" href={hrefOf({ v: "rolls" })}>Bobines</a>
      <div className="roll-grid">
        <figure className="print">
          <div className="print-paper">
            {d.series.coverUrl ? <img src={d.series.coverUrl} alt={d.series.title} draggable={false} /> : <div className="print-blank" />}
          </div>
          <figcaption className="grease">{d.creator.displayName.replace(/^\[Bot\]\s*/, "")}, {d.series.photoCount} poses</figcaption>
        </figure>

        <div className="roll-info">
          <p className="kicker">Bobine {d.case.name} ▸ {d.series.photoCount} poses</p>
          <h1 className="display">{d.series.title}</h1>
          <p className="roll-author">par <b>{d.creator.displayName}</b></p>
          {d.series.description && <p className="lede">{d.series.description}</p>}

          <div className="develop">
            <button className="btn-develop" disabled={blocked} onClick={() => job(1)}>
              <span>Développer</span><small>1 pose, {eur(d.case.priceCents)}</small>
            </button>
            <button className="btn-line" disabled={blocked} onClick={() => job(10)}>
              <span>Planche de 10</span><small>{eur(d.case.bundlePriceCents)}{discount > 0 && <em> soit -{discount} %</em>}</small>
            </button>
          </div>
          <p className="fine">
            En développant, vous demandez la livraison immédiate du contenu et renoncez au droit de rétractation (<Link href="/legal/cgv">CGV</Link>).
            Tirage aléatoire, sans valeur monétaire (<Link href="/legal/jeu-responsable">probabilités</Link>). Paiement simulé en local.
          </p>

          <table className="datasheet">
            <caption>Fiche technique</caption>
            <thead><tr><th scope="col">Rareté</th><th scope="col">Poses</th><th scope="col">Taux</th><th scope="col">Avec garantie</th></tr></thead>
            <tbody>
              {d.rarities.map((r) => (
                <tr key={r.key}>
                  <th scope="row"><i style={{ background: r.color }} />{r.label}</th>
                  <td>{r.photoCount}</td><td>{pct(r.baseRate)}</td><td>{pct(r.consolidatedRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {d.me && <Counters d={d} />}
        </div>
      </div>

      <section className="roll-contact">
        <header className="page-head small">
          <h2 className="display">La planche</h2>
          <p className="kicker">{d.collection ? `${d.collection.owned}/${d.collection.total} tirées` : `${d.series.photoCount} poses`}</p>
        </header>
        {col ? <ContactSheet photos={col.photos} tiers={col.tiers} previews={d.previews} /> : <p className="lab-wait">Planche vierge</p>}
      </section>
    </article>
  );
}

/** Pity shown as a film counter: one notch per opening, the exposed ones filled. */
function Counters({ d }: { d: CaseData }) {
  const me = d.me!;
  const rows = [
    { label: d.guaranteeTier.label, color: d.guaranteeTier.color, every: d.pity.rareEvery, left: me.rareGuaranteedIn },
    { label: d.topTier.label, color: d.topTier.color, every: d.pity.hard, left: me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED);
  if (!rows.length) return null;
  return (
    <div className="counters">
      <h2 className="kicker">Compteur</h2>
      {rows.map((r) => (
        <div key={r.label} className="counter" style={{ "--c": r.color } as React.CSSProperties}>
          <p><b>{r.label}</b> garanti dans <b>{r.left}</b> {r.left > 1 ? "poses" : "pose"}</p>
          <div className="notches" aria-hidden="true">
            {Array.from({ length: Math.min(r.every, 100) }, (_, i) => <i key={i} className={i < r.every - r.left ? "on" : ""} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------- Log (profile and history) ---------- */

type Line = HistoryItem & { caseName: string };
const when = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function Log({ me }: { me: Profile }) {
  const [rows, setRows] = useState<Line[] | null>(null);
  useEffect(() => { api<{ openings: Line[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, []);
  const s = me.stats;
  const limit = me.weeklySpendLimitCents;
  return (
    <section className="log">
      <header className="page-head">
        <h1 className="display">Carnet</h1>
        <p className="kicker">@{me.username} ▸ depuis {new Date(me.memberSince).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })}</p>
      </header>
      <dl className="log-stats">
        <div><dt>Poses développées</dt><dd>{s.openings}</dd></div>
        <div><dt>Photos différentes</dt><dd>{s.distinctPhotos}<small>/{s.totalPhotos}</small></dd></div>
        <div><dt>Séries complètes</dt><dd>{s.completedSeries}</dd></div>
        <div><dt>Éclats</dt><dd>{s.shards}</dd></div>
        <div><dt>Dépensé</dt><dd>{eur(s.totalSpentCents)}</dd></div>
      </dl>
      <div className="log-limit">
        <p><b>Cette semaine</b> {eur(me.weeklySpentCents)}{limit != null ? ` sur ${eur(limit)}` : ", sans plafond"}</p>
        {limit != null && <div className="notches wide" aria-hidden="true"><i className="on" style={{ width: `${Math.min(100, (me.weeklySpentCents / Math.max(1, limit)) * 100)}%` }} /></div>}
        <Link href="/">Régler le plafond, faire une pause</Link>
      </div>
      <table className="log-table">
        <caption>Registre des tirages</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">N°</th><th scope="col">Bobine</th><th scope="col">Pose</th><th scope="col">Rareté</th><th scope="col" /></tr></thead>
        <tbody>
          {(rows ?? []).map((r) => (
            <tr key={r.id}>
              <td>{when.format(new Date(r.at))}</td>
              <td>#{String(r.nonce).padStart(4, "0")}</td>
              <td>{r.caseName}</td>
              <td>{frameNo(r.photo.number)} {r.photo.title}</td>
              <td><i style={{ background: r.rarity.color }} />{r.rarity.label}</td>
              <td>{r.isNew ? "nouvelle" : creditedOr(r, (n) => `double, +${n}`, "double")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows && rows.length === 0 && <p className="lab-wait">Rien de développé pour l&apos;instant.</p>}
    </section>
  );
}

/* ---------- Withdrawal waiver (required before the first paid opening) ---------- */

function Waiver({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ok = async () => {
    setBusy(true);
    try { await api("/api/me/withdrawal-waiver", { method: "POST" }); onOk(); } catch { setBusy(false); }
  };
  return (
    <div className="notice-wrap" role="dialog" aria-modal="true" aria-labelledby="waiver-title">
      <div className="notice">
        <p className="kicker">Avis au tireur</p>
        <h2 id="waiver-title" className="display">Avant le premier tirage</h2>
        <p>La photo vous est livrée dès qu&apos;elle est développée. Pour la recevoir tout de suite, la loi vous demande de renoncer au délai de rétractation de 14 jours.</p>
        <label className="notice-check">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
        </label>
        <div className="notice-actions">
          <button className="btn-line" onClick={onCancel}><span>Annuler</span></button>
          <button className="btn-develop" disabled={!ticked || busy} onClick={ok}><span>Continuer</span></button>
        </div>
      </div>
    </div>
  );
}
