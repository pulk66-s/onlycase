"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, PITY_DISABLED, type CaseData, type Collection, type CraftCase, type HistoryItem, type MarketCase, type Profile, type RecoCase, type RecoReason } from "../types";
import { eur, frameNo, pct } from "../lab/shared";
import { Crank, Machine, seeded, type MachineFace } from "./machine";
import { hrefOf, parseRoute, type Route } from "./route";
import { Medals, Shelf, Showcase } from "./shelf";
import { Tray, type Pull } from "./tray";
import { creditedOr } from "@/lib/draw/duplicates";

const NAV: { route: Route; ja: string; label: string; key: Route["v"][] }[] = [
  { route: { v: "aisle" }, ja: "通路", label: "Allée", key: ["aisle", "machine"] },
  { route: { v: "shelf", slug: null }, ja: "陳列棚", label: "Vitrine", key: ["shelf"] },
  { route: { v: "ticket" }, ja: "レシート", label: "Ticket", key: ["ticket"] },
];

/** Gachapon: OnlyCase as a late-night aisle of capsule machines. A case is a machine, opening one is a turn of the crank. */
export function Gacha() {
  const [route, setRoute] = useState<Route>({ v: "aisle" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [pull, setPull] = useState<Pull | null>(null);
  const [waiver, setWaiver] = useState<(() => void) | null>(null);
  /** The coin put back in after "Encore", so the next pull still needs a turn of the crank. */
  const [again, setAgain] = useState<{ q: 1 | 10; n: number } | null>(null);
  /** Bumped after each pull, so screens reload what changed (collection, pity, medals). */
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

  if (me === null) return <div className="gacha g-loading" aria-busy="true" />;
  if (me === "out") return <div className="gacha"><Shutter onIn={loadMe} /></div>;

  /** The withdrawal waiver comes before the first paid coin goes in. */
  const pay = (go: () => void) => { if (me.withdrawalWaived) go(); else setWaiver(() => go); };
  const finish = () => { setPull(null); setVersion((v) => v + 1); void loadMe(); };

  return (
    <div className="gacha">
      <div className="tubes" aria-hidden="true"><i /><i /><i /></div>
      <header className="g-top">
        <a className="g-logo" href={hrefOf({ v: "aisle" })} aria-label="OnlyCase Gachapon, allée">
          <span className="g-logo-ja">ガチャ</span><span className="g-logo-en">ONLYCASE</span><span className="g-logo-24">24h</span>
        </a>
        <nav className="g-nav" aria-label="Gachapon">
          {NAV.map((n) => (
            <a key={n.label} href={hrefOf(n.route)} aria-current={n.key.includes(route.v) ? "page" : undefined}>
              <span lang="ja">{n.ja}</span>{n.label}
            </a>
          ))}
        </nav>
        <p className="g-meter">
          <span className="g-user">@{me.username}</span>
          <span className="cup small" title="Médailles (éclats)"><Medals n={me.stats.shards} /><b>{me.stats.shards}</b></span>
        </p>
      </header>

      <main className="g-main">
        {route.v === "aisle" && <Aisle />}
        {route.v === "machine" && (
          <MachinePage key={route.slug} slug={route.slug} me={me} version={version} again={again} pay={pay}
            onPull={(p) => setPull({ ...p, id: crypto.randomUUID() })} />
        )}
        {route.v === "shelf" && (
          <Shelf slug={route.slug} version={version}
            onCraft={(k: CraftCase, c: Collection) => setPull({ id: crypto.randomUUID(), kind: "craft", slug: k.slug, quantity: 1, seriesSlug: c.series.slug, caseName: k.name })} />
        )}
        {route.v === "ticket" && <Ticket me={me} />}
      </main>

      <footer className="g-foot">
        <span className="g-18">18+</span>
        <Link href="/legal/jeu-responsable">Jeu responsable</Link>
        <Link href="/legal/cgv">CGV</Link>
        <Link href="/">Revenir à l&apos;app actuelle</Link>
        <span className="g-foot-note" lang="ja">深夜営業 · ouvert la nuit</span>
      </footer>

      {waiver && <Waiver onCancel={() => setWaiver(null)} onOk={() => { const go = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); go(); }} />}
      {pull && (
        <Tray
          key={pull.id}
          pull={pull}
          onClose={finish}
          onAgain={() => {
            if (pull.kind === "craft") { setVersion((v) => v + 1); setPull({ ...pull, id: crypto.randomUUID() }); return; }
            finish(); setAgain({ q: pull.quantity, n: Date.now() });
          }}
          onShelf={() => { finish(); location.hash = hrefOf({ v: "shelf", slug: pull.seriesSlug }); }}
        />
      )}
    </div>
  );
}

/* ---------- Signed out: the shutter is down ---------- */

function Shutter({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  return (
    <div className={`shutter${busy ? " is-up" : ""}`}>
      <div className="shutter-metal" aria-hidden="true" />
      <div className="shutter-note">
        <p className="pop">本日も営業中</p>
        <h1 className="g-title">On lève le rideau ?</h1>
        <p className="g-sub">Capsules photo, réservé aux 18 ans et plus.</p>
        <div className="shutter-actions">
          <button className="g-btn red" disabled={busy} onClick={enter}>Entrer<small>compte de test local</small></button>
          <Link className="g-btn ghost" href="/">Se connecter</Link>
        </div>
      </div>
    </div>
  );
}

/* ---------- The aisle (the catalogue) ---------- */

/** What the hand-written POP sign on a machine says when it was picked for the viewer. */
const POP: Record<RecoReason["kind"], (r: RecoReason) => { ja: string; fr: string }> = {
  continue: (r) => ({ ja: "あと少し", fr: r.kind === "continue" ? `${r.owned}/${r.total}, presque` : "" }),
  creator: () => ({ ja: "推し", fr: "ton créateur" }),
  trending: () => ({ ja: "人気", fr: "ça part vite" }),
  new: () => ({ ja: "新入荷", fr: "arrivage" }),
};

const faceOf = (c: MarketCase): MachineFace => ({
  slug: c.slug, title: c.series.title, creator: c.creator.displayName.replace(/^\[Bot\]\s*/, ""), price: c.priceCents,
  coverUrl: c.series.coverUrl, total: c.series.photoCount,
  colors: c.tiers.flatMap((t) => Array.from({ length: t.count }, () => t.color)),
});

function Aisle() {
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [reco, setReco] = useState<Record<string, RecoReason>>({});

  useEffect(() => {
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended")
      .then((r) => setReco(Object.fromEntries(r.recommendations.map((c) => [c.slug, c.reason])))).catch(() => {});
  }, []);

  if (!cases) return <p className="g-wait">ちょっと待って</p>;
  return (
    <section className="aisle-page">
      <header className="g-head">
        <h1 className="g-title"><span lang="ja">ガチャガチャ</span>L&apos;allée</h1>
        <p className="g-sub">{cases.length} machines, une photo par capsule</p>
      </header>
      <ol className="aisle">
        {cases.map((c, i) => {
          const r = reco[c.slug];
          const pop = r ? POP[r.kind](r) : null;
          const tilt = (seeded(c.slug)() - 0.5) * 8;
          return (
            <li key={c.slug} className="aisle-slot">
              <a href={hrefOf({ v: "machine", slug: c.slug })} aria-label={`${c.series.title}, ${c.creator.displayName}, ${eur(c.priceCents)} la capsule`}>
                <Machine m={faceOf(c)} />
                {pop && <span className="pop pop-sign" style={{ "--tilt": `${tilt}deg` } as React.CSSProperties}><b lang="ja">{pop.ja}</b>{pop.fr}</span>}
                <span className="aisle-no">{frameNo(i + 1)}</span>
              </a>
            </li>
          );
        })}
      </ol>
      <div className="floor" aria-hidden="true" />
    </section>
  );
}

/* ---------- One machine (a case) ---------- */

type Step = "coin" | "crank" | "drop";

function MachinePage({ slug, me, version, again, pay, onPull }: {
  slug: string; me: Profile; version: number; again: { q: 1 | 10; n: number } | null;
  pay: (go: () => void) => void; onPull: (p: Omit<Pull, "id">) => void;
}) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [coin, setCoin] = useState<0 | 1 | 10>(0);
  const [step, setStep] = useState<Step>("coin");

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, version]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);
  // "Encore": the same coin goes back in, the crank is waiting.
  useEffect(() => { if (again) queueMicrotask(() => { setCoin(again.q); setStep("crank"); }); }, [again]);

  if (err) return <p className="g-wait">{err}</p>;
  if (!d) return <p className="g-wait">ちょっと待って</p>;

  const blocked = !d.case.active || !!me.selfExcludedUntil;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const insert = (q: 1 | 10) => {
    if (blocked) return;
    pay(() => {
      setCoin(q); setStep("crank");
      // On a phone the coins sit under the machine: bring the crank back into view.
      requestAnimationFrame(() => document.querySelector(".gacha .mc-panel")?.scrollIntoView({ behavior: "smooth", block: "center" }));
    });
  };
  const turned = () => {
    setStep("drop");
    const q = coin || 1;
    // The capsules rattle in the dome a moment before they fall.
    setTimeout(() => {
      onPull({ kind: "open", slug: d.case.slug, quantity: q as 1 | 10, seriesSlug: d.series.slug, caseName: d.case.name });
      setCoin(0); setStep("coin");
    }, 650);
  };
  const face: MachineFace = {
    slug: d.case.slug, title: d.series.title, creator: d.creator.displayName.replace(/^\[Bot\]\s*/, ""), price: d.case.priceCents,
    coverUrl: d.series.coverUrl, total: d.series.photoCount,
    colors: d.rarities.flatMap((r) => Array.from({ length: r.photoCount }, () => r.color)),
  };

  return (
    <article className="mp">
      <a className="g-back" href={hrefOf({ v: "aisle" })}>← Allée</a>
      <div className="mp-grid">
        <div className="mp-machine">
          <Machine
            m={face}
            state={step === "drop" ? "rumble" : coin ? "armed" : "idle"}
            coin={coin ? <span className={`coin-in q-${coin}`} aria-hidden="true">{coin === 10 ? "10" : "1"}</span> : null}
            crank={<Crank armed={step === "crank"} onTurned={turned} />}
          />
        </div>

        <div className="mp-side">
          <p className="pop pop-vertical" lang="ja">新発売</p>
          <h1 className="g-title mp-title">{d.series.title}</h1>
          <p className="mp-by">par <b>{d.creator.displayName}</b> ・ {d.case.name}</p>
          {d.series.description && <p className="mp-desc">{d.series.description}</p>}

          <ol className="steps" aria-label="Étapes">
            <li className={step === "coin" ? "on" : "done"}><span>1</span>Pièce</li>
            <li className={step === "crank" ? "on" : step === "drop" ? "done" : ""}><span>2</span>Manivelle</li>
            <li className={step === "drop" ? "on" : ""}><span>3</span>Capsule</li>
          </ol>

          <div className="coins" role="group" aria-label="Insérer une pièce">
            <button className="coin" disabled={blocked || step !== "coin"} onClick={() => insert(1)}>
              <span className="coin-face"><small>1回</small>{eur(d.case.priceCents)}</span>
              <span className="coin-cap">1 capsule</span>
            </button>
            <button className="coin gold" disabled={blocked || step !== "coin"} onClick={() => insert(10)}>
              <span className="coin-face"><small lang="ja">10連</small>{eur(d.case.bundlePriceCents)}</span>
              <span className="coin-cap">10 capsules{discount > 0 && <em> -{discount} %</em>}</span>
            </button>
          </div>
          {step === "crank" && <p className="mp-say" aria-live="polite">Tourne la manivelle, un tour complet.</p>}
          {blocked && <p className="mp-say warn">{me.selfExcludedUntil ? "Pause en cours, la machine est verrouillée." : "Machine hors service."}</p>}
          <p className="fine">
            En insérant une pièce, vous demandez la livraison immédiate du contenu et renoncez au droit de rétractation (<Link href="/legal/cgv">CGV</Link>).
            Tirage aléatoire, sans valeur monétaire (<Link href="/legal/jeu-responsable">probabilités</Link>). Paiement simulé en local.
          </p>

          <table className="rates">
            <caption><span lang="ja">排出率</span> Taux de sortie</caption>
            <thead><tr><th scope="col">Rareté</th><th scope="col">Photos</th><th scope="col">Taux</th><th scope="col">Avec garantie</th></tr></thead>
            <tbody>
              {d.rarities.map((r) => (
                <tr key={r.key} style={{ "--tc": r.color } as React.CSSProperties}>
                  <th scope="row"><i />{r.label}</th>
                  <td>{r.photoCount}</td><td>{pct(r.baseRate)}</td><td>{pct(r.consolidatedRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {d.me && <Ceiling d={d} />}
        </div>
      </div>

      <section className="lineup">
        <header className="lineup-head">
          <h2><span lang="ja">ラインナップ</span>Line-up</h2>
          <span>{d.collection ? `${d.collection.owned}/${d.collection.total} obtenues` : `全${d.series.photoCount}種`}</span>
        </header>
        {col ? <Showcase photos={col.photos} tiers={col.tiers} previews={d.previews} /> : <p className="g-wait">Line-up sous film plastique</p>}
      </section>
    </article>
  );
}

/** Pity, called 天井 ("ceiling") by gacha players: a gauge that fills with each capsule until the guaranteed one. */
function Ceiling({ d }: { d: CaseData }) {
  const me = d.me!;
  const rows = [
    { label: d.guaranteeTier.label, color: d.guaranteeTier.color, every: d.pity.rareEvery, left: me.rareGuaranteedIn },
    { label: d.topTier.label, color: d.topTier.color, every: d.pity.hard, left: me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED);
  if (!rows.length) return null;
  return (
    <div className="ceiling">
      <h2><span lang="ja">天井</span> Garantie</h2>
      {rows.map((r) => (
        <div key={r.label} className="ceil" style={{ "--tc": r.color, "--p": `${((r.every - r.left) / r.every) * 100}%` } as React.CSSProperties}>
          <p><b>{r.label}</b> dans {r.left} {r.left > 1 ? "capsules" : "capsule"}</p>
          <div className="ceil-tube" aria-hidden="true"><i /></div>
        </div>
      ))}
    </div>
  );
}

/* ---------- The receipt (profile and history) ---------- */

type Line = HistoryItem & { caseName: string };
const when = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

function Ticket({ me }: { me: Profile }) {
  const [rows, setRows] = useState<Line[] | null>(null);
  useEffect(() => { api<{ openings: Line[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, []);
  const s = me.stats;
  const limit = me.weeklySpendLimitCents;
  const bars = seeded(me.username);
  return (
    <section className="ticket-page">
      <div className="printer" aria-hidden="true"><span>RECEIPT</span><i /></div>
      <div className="receipt">
        <p className="r-center r-big">ONLYCASE ガチャ</p>
        <p className="r-center">Allée 4 ・ Caisse 01 ・ 24h/24</p>
        <p className="r-center">{when.format(new Date())}</p>
        <p className="r-rule" />
        <p className="r-row"><span>MEMBRE</span><span>@{me.username}</span></p>
        <p className="r-row"><span>DEPUIS</span><span>{new Date(me.memberSince).toLocaleDateString("fr-FR", { month: "2-digit", year: "numeric" })}</span></p>
        <p className="r-rule" />
        <table className="r-lines">
          <caption className="r-center">*** CAPSULES ***</caption>
          <tbody>
            {(rows ?? []).map((r) => (
              <tr key={r.id}>
                <td>{when.format(new Date(r.at))}<br /><b>No.{frameNo(r.photo.number)} {r.photo.title}</b><br />{r.caseName}</td>
                <td>{r.rarity.label}<br />{r.isNew ? "新" : creditedOr(r, (n) => `ダブり +${n}`, "ダブり")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows && rows.length === 0 && <p className="r-center">AUCUNE CAPSULE</p>}
        <p className="r-rule" />
        <p className="r-row"><span>CAPSULES</span><span>{s.openings}</span></p>
        <p className="r-row"><span>PHOTOS DIFF.</span><span>{s.distinctPhotos}/{s.totalPhotos}</span></p>
        <p className="r-row"><span>SÉRIES COMPLÈTES</span><span>{s.completedSeries}</span></p>
        <p className="r-row"><span>MÉDAILLES</span><span>{s.shards}</span></p>
        <p className="r-row r-big"><span>TOTAL</span><span>{eur(s.totalSpentCents)}</span></p>
        <p className="r-rule" />
        <p className="r-row"><span>CETTE SEMAINE</span><span>{eur(me.weeklySpentCents)}</span></p>
        <p className="r-row"><span>PLAFOND</span><span>{limit != null ? eur(limit) : "AUCUN"}</span></p>
        <p className="r-center"><Link href="/">Régler le plafond, faire une pause</Link></p>
        <p className="r-center"><Link href="/legal/jeu-responsable">Jeu responsable</Link></p>
        <p className="r-rule" />
        <p className="barcode" aria-hidden="true">
          {Array.from({ length: 46 }, (_, i) => <i key={i} style={{ width: `${1 + Math.floor(bars() * 3)}px`, marginRight: `${1 + Math.floor(bars() * 2)}px` }} />)}
        </p>
        <p className="r-center">ありがとうございました</p>
        <p className="r-center">merci, à la prochaine</p>
      </div>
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
    <div className="g-modal-wrap" role="dialog" aria-modal="true" aria-labelledby="g-waiver">
      <div className="g-modal">
        <p className="g-modal-tag" lang="ja">ご注意</p>
        <h2 id="g-waiver" className="g-title">Avant la première pièce</h2>
        <p>La photo vous est livrée dès que la capsule tombe. Pour la recevoir tout de suite, la loi vous demande de renoncer au délai de rétractation de 14 jours.</p>
        <label className="g-check">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
        </label>
        <div className="g-modal-actions">
          <button className="g-btn ghost" onClick={onCancel}>Annuler</button>
          <button className="g-btn red" disabled={!ticked || busy} onClick={ok}>Continuer</button>
        </div>
      </div>
    </div>
  );
}
