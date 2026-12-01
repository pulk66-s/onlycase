"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type HistoryItem, type MarketCase, type MyCollection, type Profile, type RecoCase, type RecoReason } from "../types";
import { eur } from "../lab/shared";
import { bare, boardsOf, hash, hrefOf, parseRoute, readStyle, saveStyle, stamp, STYLES, type Route, type Style } from "./lib";
import { Thread } from "./thread";
import { creditedOr } from "@/lib/draw/duplicates";

/** Le Board: OnlyCase as an imageboard. Creators are boards, cases are threads, each pull is a post whose number checks the rarity. */
export function Board() {
  const [route, setRoute] = useState<Route>({ v: "catalog", board: "oc" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [style, setStyle] = useState<Style>("yotsuba");

  useEffect(() => {
    const sync = () => setRoute(parseRoute(location.hash));
    queueMicrotask(() => { sync(); setStyle(readStyle()); });
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [route]);

  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);
  useEffect(() => {
    if (me && me !== "out" && !cases) api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
  }, [me, cases]);

  const boards = useMemo(() => boardsOf((cases ?? []).map((c) => c.creator)), [cases]);
  const pick = (s: Style) => { setStyle(s); saveStyle(s); };

  if (me === null) return <div className={`chan s-${style}`} aria-busy="true" />;
  if (me === "out") return <div className={`chan s-${style}`}><Door onIn={loadMe} /></div>;

  const board = route.v === "catalog" ? boards.find((b) => b.code === route.board) : undefined;

  return (
    <div className={`chan s-${style}`}>
      <nav className="boardlist" aria-label="Boards">
        <span>[<a href={hrefOf({ v: "catalog", board: "oc" })}>oc</a>{boards.map((b) => <span key={b.code}> / <a href={hrefOf({ v: "catalog", board: b.code })} title={b.name}>{b.code}</a></span>)}]</span>
        {" "}
        <span>[<a href={hrefOf({ v: "archive" })}>archive</a> / <a href={hrefOf({ v: "you" })}>you</a>]</span>
        <span className="bl-right">
          [<span className="bl-user">{me.username}</span>] [Éclats : {me.stats.shards}] [<Link href="/">Accueil</Link>]
        </span>
      </nav>

      <Head
        title={route.v === "archive" ? "/my/ - Archive" : route.v === "you" ? "/you/ - Mes posts" : board ? `/${board.code}/ - ${board.name}` : "/oc/ - OnlyCase"}
        sub={route.v === "archive" ? "Toutes les séries entamées, rangées comme des threads morts." : route.v === "you" ? `Posts de ${me.username}` : board ? "Les séries d'un seul créateur." : "Photos originales, tirées au hasard."}
        cover={cases?.find((c) => (board ? c.creator.handle === board.handle : true) && c.series.coverUrl)?.series.coverUrl ?? null}
      />

      <div className="globalmsg">
        <b>Jeu responsable.</b> Les tirages sont aléatoires et sans valeur monétaire. Fixe un plafond ou fais une pause depuis <Link href="/">ton profil</Link>.
        {me.weeklySpendLimitCents != null && <> Cette semaine : {eur(me.weeklySpentCents)} sur {eur(me.weeklySpendLimitCents)}.</>}
      </div>
      <hr />

      {!cases && <p className="loading">Chargement…</p>}
      {cases && route.v === "catalog" && <Catalog key={route.board} cases={board ? cases.filter((c) => c.creator.handle === board.handle) : cases} />}
      {cases && route.v === "thread" && <Thread key={route.slug} slug={route.slug} me={me} cases={cases} boards={boards} onPosted={loadMe} />}
      {cases && route.v === "archive" && <Archive cases={cases} />}
      {route.v === "you" && <You me={me} />}

      <hr />
      <footer className="chan-foot">
        <div className="boardlist">
          [<a href={hrefOf({ v: "catalog", board: "oc" })}>oc</a>{boards.map((b) => <span key={b.code}> / <a href={hrefOf({ v: "catalog", board: b.code })}>{b.code}</a></span>)}]
        </div>
        <label className="stylepick">
          Style :{" "}
          <select value={style} onChange={(e) => pick(e.target.value as Style)}>
            {STYLES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <p className="foot-links">
          [<Link href="/legal/jeu-responsable">Jeu responsable</Link>] [<Link href="/legal/cgv">CGV</Link>] [<Link href="/">Revenir à l&apos;app actuelle</Link>]
        </p>
        <p className="disclaimer">
          Réservé aux 18 ans et plus. Toutes les photos appartiennent à leurs créateurs. Les tirages sont aléatoires, les probabilités sont publiées sur chaque thread.
          Paiement simulé en local.
        </p>
      </footer>
    </div>
  );
}

/** Board banner (a cropped cover) and title, as on top of every page. */
function Head({ title, sub, cover }: { title: string; sub: string; cover: string | null }) {
  return (
    <header className="boardhead">
      <div className="banner" aria-hidden="true">
        {cover && <img src={cover} alt="" draggable={false} />}
        <span>OnlyCase</span>
      </div>
      <h1 className="boardtitle">{title}</h1>
      <p className="boardsub">{sub}</p>
    </header>
  );
}

/* ---------- Signed out: the 18+ disclaimer ---------- */

function Door({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  return (
    <div className="door">
      <Head title="/oc/ - OnlyCase" sub="Photos originales, tirées au hasard." cover={null} />
      <div className="box">
        <h2 className="box-title">Avertissement</h2>
        <div className="box-body">
          <p>Pour accéder à cette section, vous devez avoir <b>18 ans ou plus</b> et accepter ce qui suit :</p>
          <ol>
            <li>Le contenu est réservé aux adultes.</li>
            <li>Chaque tirage est aléatoire. Les probabilités sont publiées et vérifiables.</li>
            <li>Les photos ne s&apos;échangent pas contre de l&apos;argent.</li>
            <li>Vous pouvez fixer un plafond ou vous bannir vous-même à tout moment.</li>
          </ol>
          <p className="door-actions">
            [<button className="linkbtn" disabled={busy} onClick={enter}>Accepter</button>] compte de test local{" "}
            [<Link href="/">Se connecter</Link>]
          </p>
        </div>
      </div>
    </div>
  );
}

/* ---------- Catalogue: one thread per series ---------- */

type Op = { series: MarketCase["series"]; creator: MarketCase["creator"]; cases: MarketCase[]; owned: number | null; reason?: RecoReason; bump: number };
type Sort = "bump" | "replies" | "price";

function Catalog({ cases }: { cases: MarketCase[] }) {
  const [reco, setReco] = useState<RecoCase[]>([]);
  const [mine, setMine] = useState<MyCollection[]>([]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>("bump");
  const [large, setLarge] = useState(false);
  const [teaser, setTeaser] = useState(true);

  useEffect(() => {
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => {});
    api<{ collections: MyCollection[] }>("/api/me/collections").then((r) => setMine(r.collections)).catch(() => {});
  }, []);

  const ops = useMemo(() => {
    const by = new Map<string, Op>();
    cases.forEach((c, i) => {
      const op = by.get(c.series.slug) ?? { series: c.series, creator: c.creator, cases: [], owned: null, bump: 1000 + i };
      op.cases.push(c);
      by.set(c.series.slug, op);
    });
    reco.forEach((r, i) => { const op = by.get(r.series.slug); if (op && !op.reason) { op.reason = r.reason; op.bump = i; } });
    mine.forEach((m) => { const op = by.get(m.slug); if (op) op.owned = m.owned; });
    let list = [...by.values()];
    const needle = q.trim().toLowerCase();
    if (needle) list = list.filter((o) => `${o.series.title} ${o.creator.displayName}`.toLowerCase().includes(needle));
    const sticky = (o: Op) => (o.reason?.kind === "continue" ? 0 : 1);
    const key: Record<Sort, (o: Op) => number> = { bump: (o) => o.bump, replies: (o) => -o.series.photoCount, price: (o) => Math.min(...o.cases.map((c) => c.priceCents)) };
    return list.sort((a, b) => sticky(a) - sticky(b) || key[sort](a) - key[sort](b));
  }, [cases, reco, mine, q, sort]);

  return (
    <section className="catalog">
      <div className="navlinks">
        [<a href="#bottom" onClick={(e) => { e.preventDefault(); window.scrollTo(0, document.body.scrollHeight); }}>Bas</a>]
        {" "}[<a href={hrefOf({ v: "archive" })}>Archive</a>]
        <span className="ctrl">
          <label>Recherche : <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Chercher dans les OP" /></label>
          <label>Trier par : <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="bump">Bump</option><option value="replies">Réponses</option><option value="price">Prix</option>
          </select></label>
          <label>Taille : <select value={large ? "l" : "s"} onChange={(e) => setLarge(e.target.value === "l")}>
            <option value="s">Petite</option><option value="l">Grande</option>
          </select></label>
          <label>Texte : <select value={teaser ? "y" : "n"} onChange={(e) => setTeaser(e.target.value === "y")}>
            <option value="y">Oui</option><option value="n">Non</option>
          </select></label>
        </span>
      </div>
      <hr />
      <div className={`threads${large ? " large" : ""}`}>
        {ops.map((o) => {
          const cheapest = Math.min(...o.cases.map((c) => c.priceCents));
          const tiers = o.cases[0].tiers;
          return (
            <article key={o.series.slug} className="cthread">
              <a href={hrefOf({ v: "thread", slug: o.cases[0].slug })} className="cthumb">
                {o.series.coverUrl ? <img src={o.series.coverUrl} alt="" loading="lazy" draggable={false} /> : <span className="nofile">pas de fichier</span>}
              </a>
              <div className="cmeta" title="Réponses / Images à vous">
                R: <b>{o.series.photoCount}</b> / I: <b>{o.owned ?? 0}</b>
                {o.reason?.kind === "continue" && <span className="ctag sticky">Épinglé</span>}
                {o.reason?.kind === "trending" && <span className="ctag">Bumpé</span>}
                {o.reason?.kind === "new" && <span className="ctag new">Nouveau</span>}
              </div>
              {teaser && (
                <p className="cteaser">
                  <b>{o.series.title}</b>: par {bare(o.creator.displayName)}. {o.cases.length > 1 ? `${o.cases.length} bobines, dès ${eur(cheapest)}` : eur(cheapest)}.{" "}
                  <span className="quote">&gt;{tiers.map((t) => `${t.count} ${t.label}`).join(", ")}</span>
                </p>
              )}
            </article>
          );
        })}
      </div>
      {!ops.length && <p className="loading">Aucun thread.</p>}
    </section>
  );
}

/* ---------- Archive: the collection ---------- */

function Archive({ cases }: { cases: MarketCase[] }) {
  const [list, setList] = useState<MyCollection[] | null>(null);
  useEffect(() => { api<{ collections: MyCollection[] }>("/api/me/collections").then((r) => setList(r.collections)).catch(() => setList([])); }, []);
  if (!list) return <p className="loading">Chargement…</p>;
  const caseOf = (series: string) => cases.find((c) => c.series.slug === series)?.slug;
  return (
    <section className="archive">
      <p className="navlinks">[<a href={hrefOf({ v: "catalog", board: "oc" })}>Retour</a>] {list.length} {list.length > 1 ? "séries entamées" : "série entamée"}, {list.filter((c) => c.owned === c.total).length} complètes.</p>
      <table className="arc">
        <thead><tr><th>No.</th><th>Série</th><th>Créateur</th><th>Images</th><th /></tr></thead>
        <tbody>
          {list.map((c) => {
            const slug = caseOf(c.slug);
            return (
              <tr key={c.slug}>
                <td>{40_000_000 + (hash(c.slug) % 8_000_000)}</td>
                <td><b className="subject">{c.title}</b>{c.owned === c.total && <span className="redtext"> (SÉRIE COMPLÈTE)</span>}</td>
                <td>{bare(c.creator.displayName)}</td>
                <td><span className="pbar" style={{ "--p": `${(c.owned / Math.max(1, c.total)) * 100}%` } as React.CSSProperties} />{c.owned}/{c.total}</td>
                <td>{slug ? <>[<a href={hrefOf({ v: "thread", slug })}>Voir</a>]</> : "[Archivé]"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!list.length && <p className="loading">Archive vide. [<a href={hrefOf({ v: "catalog", board: "oc" })}>Va poster</a>]</p>}
    </section>
  );
}

/* ---------- Your posts: profile and history ---------- */

type Line = HistoryItem & { caseName: string };

function You({ me }: { me: Profile }) {
  const [rows, setRows] = useState<Line[] | null>(null);
  useEffect(() => { api<{ openings: Line[] }>("/api/me/history?pageSize=100").then((r) => setRows(r.openings)).catch(() => setRows([])); }, []);
  const s = me.stats;
  return (
    <section className="you">
      <div className="box stats">
        <h2 className="box-title">Stats de {me.username}</h2>
        <div className="box-body">
          <p>Posts : <b>{s.openings}</b>. Images uniques : <b>{s.distinctPhotos}</b>/{s.totalPhotos}. Séries complètes : <b>{s.completedSeries}</b>. Éclats : <b>{s.shards}</b>.</p>
          <p>Meilleur GET : {s.bestRarity ? <b style={{ color: s.bestRarity.color }}>{s.bestRarity.label}</b> : "aucun"}. Dépensé : <b>{eur(s.totalSpentCents)}</b>, cette semaine {eur(me.weeklySpentCents)}{me.weeklySpendLimitCents != null ? ` sur ${eur(me.weeklySpendLimitCents)}` : ", sans plafond"}.</p>
          <p>Inscrit le {new Date(me.memberSince).toLocaleDateString("fr-FR")}. [<Link href="/">Plafond, pause, auto-ban</Link>]</p>
        </div>
      </div>
      <table className="arc">
        <thead><tr><th>Date</th><th>No.</th><th>Thread</th><th>Image</th><th>Rareté</th><th /></tr></thead>
        <tbody>
          {(rows ?? []).map((r) => (
            <tr key={r.id}>
              <td className="dt">{stamp(new Date(r.at))}</td>
              <td>{r.nonce}</td>
              <td>{r.caseName}</td>
              <td>{String(r.photo.number).padStart(2, "0")} {r.photo.title}</td>
              <td><b style={{ color: r.rarity.color }}>{r.rarity.label}</b></td>
              <td>{r.isNew ? <span className="quote">&gt;nouvelle</span> : <span className="quote">&gt;{creditedOr(r, (n) => `doublon +${n}`, "doublon")}</span>}{r.bundle > 1 && <small> (x{r.bundle})</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows && !rows.length && <p className="loading">Aucun post. Lurk moar.</p>}
    </section>
  );
}
