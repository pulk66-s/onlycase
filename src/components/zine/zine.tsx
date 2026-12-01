"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { api, PITY_DISABLED, type CaseData, type Collection, type CraftCase, type HistoryItem, type MarketCase, type Profile, type RecoCase, type RecoReason } from "../types";
import { Collages } from "./collage";
import { Copier, type Job } from "./copier";
import { artist, caseLine, Circle, eur, folioOf, Halftone, hash, hrefOf, issueOrder, no, Page, parseRoute, pct, Ransom, rnd, Scissors, spotOf, Tape, Underline, type Route } from "./shared";
import { creditedOr } from "@/lib/draw/duplicates";

const NAV: { route: Route; label: string; key: Route["v"][] }[] = [
  { route: { v: "cover" }, label: "couv'", key: ["cover"] },
  { route: { v: "sommaire" }, label: "sommaire", key: ["sommaire", "article"] },
  { route: { v: "collage", slug: null }, label: "collages", key: ["collage"] },
  { route: { v: "courrier" }, label: "courrier", key: ["courrier"] },
];

const ISSUE = "N°11";
const month = () => new Date().toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

/** The Fanzine: OnlyCase as a photocopied punk zine. Cases are articles, an opening is a trip to the copier, the collection is a collage. */
export function Zine() {
  const [route, setRoute] = useState<Route>({ v: "cover" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [reco, setReco] = useState<RecoCase[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [waiver, setWaiver] = useState<Job | null>(null);
  /** Bumped after each copy, so pages reload what changed (collection, counters, shards). */
  const [version, setVersion] = useState(0);
  /** Which way the last page turned, for the flip. */
  const [dir, setDir] = useState<"fwd" | "back">("fwd");
  const lastFolio = useRef(0);

  useEffect(() => {
    const sync = () => setRoute(parseRoute(location.hash));
    queueMicrotask(sync);
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [route]);

  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);
  // Once signed in, not on every profile refresh.
  const signedIn = !!me && me !== "out";
  useEffect(() => {
    if (!signedIn) return;
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(issueOrder(r.cases))).catch(() => setCases([]));
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => {});
  }, [signedIn]);

  const order = cases ?? [];
  const folio = folioOf(route, order);
  useEffect(() => {
    queueMicrotask(() => setDir(folio >= lastFolio.current ? "fwd" : "back"));
    lastFolio.current = folio;
  }, [folio]);

  // The arrow keys turn the pages, as long as nothing is open on top.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (job || waiver || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [role=dialog]")) return;
      const rel = e.key === "ArrowRight" ? "next" : e.key === "ArrowLeft" ? "prev" : null;
      const link = rel && document.querySelector<HTMLAnchorElement>(`.z-turns a[rel=${rel}]`);
      if (link) link.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [job, waiver]);

  if (me === null) return <div className="zine" aria-busy="true" />;
  if (me === "out") return <div className="zine"><Door onIn={loadMe} /></div>;

  const copy = (j: Omit<Job, "id">) => {
    const next = { ...j, id: crypto.randomUUID() };
    if (j.kind === "open" && !me.withdrawalWaived) setWaiver(next); else setJob(next);
  };
  const finish = () => { setJob(null); setVersion((v) => v + 1); void loadMe(); };

  const at = route.v === "article" ? order.findIndex((c) => c.slug === route.slug) : -1;
  const article = (i: number) => (order[i] ? hrefOf({ v: "article", slug: order[i].slug }) : undefined);
  const nav = {
    cover: { next: hrefOf({ v: "sommaire" }) },
    sommaire: { prev: hrefOf({ v: "cover" }), next: article(0) ?? hrefOf({ v: "collage", slug: null }) },
    article: { prev: at > 0 ? article(at - 1) : hrefOf({ v: "sommaire" }), next: article(at + 1) ?? hrefOf({ v: "collage", slug: null }) },
    collage: { prev: order.length ? article(order.length - 1) : hrefOf({ v: "sommaire" }), next: hrefOf({ v: "courrier" }) },
    courrier: { prev: hrefOf({ v: "collage", slug: null }) },
  }[route.v] as { prev?: string; next?: string };

  return (
    <div className="zine">
      <header className="z-mast">
        <a className="z-logo" href={hrefOf({ v: "cover" })} aria-label="OnlyCase, le zine, couverture">
          <b>ONLYCASE</b><span>zine {ISSUE}</span>
        </a>
        <nav className="z-nav" aria-label="Le zine">
          {NAV.map((n) => {
            const on = n.key.includes(route.v);
            return <a key={n.label} href={hrefOf(n.route)} aria-current={on ? "page" : undefined}>{n.label}{on && <Circle />}</a>;
          })}
        </nav>
        <p className="z-me"><span>@{me.username}</span><span><b>{me.stats.shards}</b> éclats</span></p>
      </header>

      <main className={`z-main z-turn-${dir}`} key={`${route.v}/${"slug" in route ? route.slug : ""}`}>
        {route.v === "cover" && <Cover me={me} cases={cases} reco={reco} />}
        {route.v === "sommaire" && (cases ? <Sommaire order={order} /> : <p className="z-wait">Agrafage…</p>)}
        {route.v === "article" && <Article slug={route.slug} folio={folio} me={me} version={version} onCopy={copy} />}
        {route.v === "collage" && <Collages slug={route.slug} version={version} folio={folio} onCraft={(k: CraftCase, c: Collection, spot: string) => copy({ kind: "craft", slug: k.slug, quantity: 1, seriesSlug: c.series.slug, seriesTitle: c.series.title, caseName: k.name, spot })} />}
        {route.v === "courrier" && <Courrier me={me} folio={folio} />}

        <nav className="z-turns" aria-label="Pages">
          {nav.prev ? <a className="z-prev" href={nav.prev} rel="prev">page précédente</a> : <span />}
          {nav.next ? <a className="z-next" href={nav.next} rel="next">page suivante</a> : <span />}
        </nav>
      </main>

      <footer className="z-foot">
        <span className="z-18">18+</span>
        <Link href="/legal/jeu-responsable">Jeu responsable</Link>
        <Link href="/legal/cgv">CGV</Link>
        <Link href="/">Revenir à l&apos;app actuelle</Link>
        <span className="z-foot-note">Ne pas jeter sur la voie publique. Photocopié avec amour, tiré au hasard.</span>
      </footer>

      {waiver && <Waiver onCancel={() => setWaiver(null)} onOk={() => { const j = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); setJob(j); }} />}
      {job && (
        <Copier
          key={job.id}
          job={job}
          onClose={finish}
          onAgain={() => { setVersion((v) => v + 1); setJob({ ...job, id: crypto.randomUUID() }); }}
          onCollage={() => { finish(); location.hash = hrefOf({ v: "collage", slug: job.seriesSlug }); }}
        />
      )}
    </div>
  );
}

/* ---------- Signed out: the cover, stapled shut ---------- */

function Door({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  return (
    <div className="z-spread z-door">
      <Page side="single" className="z-cover">
        <span className="z-issue">{ISSUE}<Circle /></span>
        <Ransom className="z-cover-title" text="Only Case" />
        <p className="z-cover-sub">fanzine de photos à collectionner, tiré au hasard, {month()}</p>
        <p className="z-sticker">18+ seulement</p>
        <div className="z-door-actions">
          <button className="z-coupon" disabled={busy} onClick={enter}>
            <Scissors />
            <span className="z-coupon-kind">Bon pour</span>
            <b>Entrer</b>
            <small>compte de test local</small>
          </button>
          <Link className="z-btn" href="/">Se connecter</Link>
        </div>
        <p className="z-door-note">Dedans : des séries de photos, une photocopieuse, et le hasard.<Tape /></p>
        <span className="z-dots" aria-hidden="true" />
      </Page>
    </div>
  );
}

/* ---------- Cover spread: the cover, and the front page ---------- */

/** What the editor scribbles next to a case picked for the reader. */
const SCRIBBLE: Record<RecoReason["kind"], (r: RecoReason) => string> = {
  continue: (r) => (r.kind === "continue" ? `${r.owned}/${r.total}, à finir !` : ""),
  creator: () => "tu suis",
  trending: () => "ça tourne",
  new: () => "tout frais",
};

function Cover({ me, cases, reco }: { me: Profile; cases: MarketCase[] | null; reco: RecoCase[] }) {
  // One clipping per series: two editions of the same series would show the same cover twice.
  const picks = [...new Map((reco.length ? reco : cases ?? []).map((c) => [c.series.slug, c])).values()].slice(0, 6);
  const pile = picks.filter((c) => c.series.coverUrl).slice(0, 4);
  const creators = new Set((cases ?? []).map((c) => c.creator.handle)).size;
  return (
    <div className="z-spread">
      <Page side="left" className="z-cover">
        <span className="z-issue">{ISSUE}<Circle /></span>
        <Ransom className="z-cover-title" text="Only Case" />
        <p className="z-cover-sub">fanzine de photos à collectionner, {month()}</p>
        <div className="z-pile" aria-hidden="true">
          {pile.map((c, i) => (
            <a key={c.slug} href={hrefOf({ v: "article", slug: c.slug })} tabIndex={-1} className="z-pile-item" style={{ "--rot": `${(rnd(hash(c.slug), i) - 0.5) * 16}deg`, "--i": i } as CSSProperties}>
              <img className="z-xerox" src={c.series.coverUrl!} alt="" draggable={false} />
              <Tape />
            </a>
          ))}
        </div>
        <ul className="z-cover-lines">
          {picks.slice(0, 3).map((c) => <li key={c.slug}><a href={hrefOf({ v: "article", slug: c.slug })}>{c.series.title}</a></li>)}
          <li>+ le courrier des lecteurs</li>
        </ul>
        {cases && <p className="z-sticker">{cases.length} articles, {creators} {creators > 1 ? "créateurs" : "créateur"}</p>}
        <span className="z-dots" aria-hidden="true" />
      </Page>

      <Page side="right" folio={1} className="z-une">
        <Ransom as="h2" text="À la une" />
        <p className="z-typed z-edito">
          Salut @{me.username}. Une photocopieuse, des séries de photos, et chaque copie sort au hasard. Les doubles partent en éclats, les éclats paient des copies.
        </p>
        <ol className="z-clips">
          {picks.map((c) => {
            const reason = "reason" in c ? (c as RecoCase).reason : null;
            const s = hash(c.slug);
            return (
              <li key={c.slug} className="z-clip" style={{ "--rot": `${(rnd(s, 3) - 0.5) * 4}deg`, "--spot": spotOf(c.creator.handle) } as CSSProperties}>
                <a href={hrefOf({ v: "article", slug: c.slug })}>
                  <span className="z-clip-img">{c.series.coverUrl ? <img className="z-xerox" src={c.series.coverUrl} alt="" loading="lazy" draggable={false} /> : null}</span>
                  <span className="z-clip-text">
                    <b>{c.series.title}</b>
                    <small>par {artist(c.creator.displayName)}, {c.series.photoCount} photos, {eur(c.priceCents)}</small>
                  </span>
                  {reason && <span className="z-hand z-clip-note">{SCRIBBLE[reason.kind](reason)}</span>}
                </a>
              </li>
            );
          })}
        </ol>
        <a className="z-hand z-more" href={hrefOf({ v: "sommaire" })}>le sommaire complet<Underline /></a>
      </Page>
    </div>
  );
}

/* ---------- Sommaire ---------- */

function Sommaire({ order }: { order: MarketCase[] }) {
  // Grouped by creator, split in two pages of about the same length.
  const groups: { handle: string; name: string; items: { c: MarketCase; page: number }[] }[] = [];
  order.forEach((c, i) => {
    let g = groups.find((x) => x.handle === c.creator.handle);
    if (!g) groups.push(g = { handle: c.creator.handle, name: artist(c.creator.displayName), items: [] });
    g.items.push({ c, page: 4 + 2 * i });
  });
  const half = order.length / 2;
  let seen = 0;
  const left: typeof groups = [], right: typeof groups = [];
  for (const g of groups) { (seen < half ? left : right).push(g); seen += g.items.length; }

  const list = (gs: typeof groups) => gs.map((g) => (
    <section key={g.handle} className="z-toc-group" style={{ "--spot": spotOf(g.handle) } as CSSProperties}>
      <h3 className="z-hand">{g.name}<Underline /></h3>
      <ol>
        {g.items.map(({ c, page }) => (
          <li key={c.slug}>
            <a href={hrefOf({ v: "article", slug: c.slug })}>
              <span className="z-toc-title">{caseLine(c.name)}</span>
              <span className="z-toc-dots" aria-hidden="true" />
              <span className="z-toc-page">p.{page}</span>
            </a>
            <small>{c.series.photoCount} photos, {eur(c.priceCents)}</small>
          </li>
        ))}
      </ol>
    </section>
  ));

  return (
    <div className="z-spread">
      <Page side="left" folio={2} className="z-toc">
        <Ransom text="Sommaire" />
        <p className="z-kicker">{order.length} articles, {groups.length} créateurs</p>
        {list(left)}
      </Page>
      <Page side="right" folio={3} className="z-toc">
        {list(right)}
        {!right.length && <p className="z-hand z-toc-end">fin du sommaire</p>}
      </Page>
    </div>
  );
}

/* ---------- One article: a case ---------- */

function Article({ slug, folio, me, version, onCopy }: { slug: string; folio: number; me: Profile; version: number; onCopy: (j: Omit<Job, "id">) => void }) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, version]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);

  if (err) return <p className="z-wait">{err}</p>;
  if (!d) return <p className="z-wait">Photocopie de l&apos;article…</p>;

  const spot = spotOf(d.creator.handle);
  const blocked = !d.case.active || !!(me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date());
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const job = (quantity: 1 | 10) => onCopy({ kind: "open", slug: d.case.slug, quantity, seriesSlug: d.series.slug, seriesTitle: d.series.title, caseName: caseLine(d.case.name), spot });
  const maxRate = Math.max(...d.rarities.map((r) => r.baseRate), 0.0001);
  const teaser = new Map(d.previews.map((p) => [p.id, p.previewUrl]));

  return (
    <div className="z-spread" style={{ "--spot": spot } as CSSProperties}>
      <Page side="left" folio={folio} className="z-art">
        <p className="z-kicker">Interview, {artist(d.creator.displayName)}</p>
        <Ransom text={d.series.title} />
        <figure className="z-art-photo">
          {d.series.coverUrl ? <Halftone src={d.series.coverUrl} cell={6} /> : <span className="z-art-blank">pas de photo de couv&apos;</span>}
          <Tape className="t1" /><Tape className="t2" />
          <figcaption className="z-hand">{d.series.photoCount} photos, {caseLine(d.case.name)}</figcaption>
        </figure>
        <div className="z-qa z-typed">
          <p><b>Z :</b> C&apos;est quoi, cette série ?</p>
          <p><b>{artist(d.creator.displayName)} :</b> {d.series.description ?? `${d.series.photoCount} photos, à collectionner une par une.`}</p>
          <p><b>Z :</b> Et la plus dure à avoir ?</p>
          <p><b>{artist(d.creator.displayName)} :</b> {d.topTier.label}. {pct(d.rarities.find((r) => r.label === d.topTier.label)?.baseRate ?? 0)} par copie. Bonne chance.</p>
        </div>
      </Page>

      <Page side="right" folio={folio + 1} className="z-art z-art-right">
        <section className="z-howto" aria-labelledby="howto">
          <h2 id="howto" className="z-stencil-title">Mode d&apos;emploi</h2>
          <table className="z-odds">
            <caption className="z-hand">tes chances par copie</caption>
            <thead><tr><th scope="col">rareté</th><th scope="col">photos</th><th scope="col">chance</th><th scope="col">avec garantie</th></tr></thead>
            <tbody>
              {d.rarities.map((r) => (
                <tr key={r.key} style={{ "--tc": r.color, "--w": `${Math.max(4, Math.sqrt(r.baseRate / maxRate) * 100)}%` } as CSSProperties}>
                  <th scope="row">{r.label}</th>
                  <td>{r.photoCount}</td>
                  <td className="z-odds-bar"><span><i /></span><b>{pct(r.baseRate)}</b></td>
                  <td>{pct(r.consolidatedRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.me && <Tallies d={d} />}
        </section>

        <div className="z-buy">
          <button className="z-coupon" disabled={blocked} onClick={() => job(1)}>
            <Scissors />
            <span className="z-coupon-kind">Bon pour</span>
            <b>1 copie</b>
            <span className="z-coupon-price">{eur(d.case.priceCents)}</span>
          </button>
          <button className="z-coupon z-coupon-ten" disabled={blocked} onClick={() => job(10)}>
            <Scissors />
            <span className="z-coupon-kind">Bon pour</span>
            <b>10 copies</b>
            <span className="z-coupon-price">{eur(d.case.bundlePriceCents)}</span>
            {discount > 0 && <small className="z-coupon-off">-{discount} %</small>}
          </button>
        </div>
        {blocked && <p className="z-hand z-blocked">{!d.case.active ? "plus de papier pour cette série" : "en pause jusqu'au " + new Date(me.selfExcludedUntil!).toLocaleDateString("fr-FR")}</p>}
        <p className="z-fine">
          Une copie, c&apos;est la livraison immédiate d&apos;un contenu numérique : pas de rétractation (<Link href="/legal/cgv">CGV</Link>).
          Tirage aléatoire, sans valeur monétaire (<Link href="/legal/jeu-responsable">probabilités, jeu responsable</Link>). Paiement simulé en local.
        </p>

        <section className="z-strip" aria-label="La série">
          <h3 className="z-hand">la série{d.collection ? `, ${d.collection.owned}/${d.collection.total} collées` : ""}</h3>
          <a className="z-strip-grid" href={hrefOf({ v: "collage", slug: d.series.slug })} aria-label="Voir le collage de la série">
            {(col?.photos ?? []).map((p) => {
              const src = p.quantity > 0 && !p.removed ? p.thumbUrl ?? p.imageUrl : null;
              const blur = !src ? teaser.get(p.id) : undefined;
              return (
                <span key={p.id} className={`z-strip-cell${src ? " is-owned" : ""}`}>
                  {src && (p.thumbUrl || p.kind === "image") ? <img src={src} alt="" loading="lazy" draggable={false} /> : null}
                  {blur && <img className="z-xerox z-teaser" src={blur} alt="" loading="lazy" draggable={false} />}
                  <i>{no(p.number)}</i>
                </span>
              );
            })}
          </a>
        </section>
      </Page>
    </div>
  );
}

/** The guarantee as tally marks: one stroke per copy since the last one, five to a bundle. */
function Tallies({ d }: { d: CaseData }) {
  const me = d.me!;
  const rows = [
    { label: d.guaranteeTier.label, every: d.pity.rareEvery, left: me.rareGuaranteedIn },
    { label: d.topTier.label, every: d.pity.hard, left: me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED);
  if (!rows.length) return null;
  return (
    <div className="z-tallies">
      {rows.map((r) => {
        const done = Math.max(0, r.every - r.left);
        const shown = Math.min(done, 60);
        return (
          <div key={r.label} className="z-tally-row">
            <span className="z-tally" role="img" aria-label={`${done} copies sur ${r.every}`}>
              {Array.from({ length: Math.ceil(shown / 5) }, (_, g) => {
                const n = Math.min(5, shown - g * 5);
                return <i key={g} className={`n${n}`} />;
              })}
              {done > shown && <em>+{done - shown}</em>}
            </span>
            <span className="z-hand">{r.label} garanti dans {r.left} {r.left > 1 ? "copies" : "copie"}</span>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Courrier des lecteurs (profile and history) ---------- */

type Line = HistoryItem & { caseName: string };
const day = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit" });

function Courrier({ me, folio }: { me: Profile; folio: number }) {
  const [rows, setRows] = useState<Line[] | null>(null);
  useEffect(() => { api<{ openings: Line[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, []);
  const s = me.stats;
  const limit = me.weeklySpendLimitCents;
  const since = new Date(me.memberSince).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

  return (
    <div className="z-spread">
      <Page side="left" folio={folio} className="z-mail">
        <Ransom text="Courrier des lecteurs" />
        <article className="z-letter z-typed">
          <p>Chère rédac&apos;,</p>
          <p>
            Ça fait {s.openings} {s.openings > 1 ? "photocopies" : "photocopie"} que je tire : {s.distinctPhotos} photos différentes sur {s.totalPhotos},
            {" "}{s.completedSeries} {s.completedSeries > 1 ? "séries complètes" : "série complète"} et {s.shards} éclats en poche.
            {s.bestRarity ? <> Ma plus belle : <span className="z-hl" style={{ "--tc": s.bestRarity.color } as CSSProperties}>{s.bestRarity.label}</span>.</> : null}
          </p>
          <p>J&apos;ai mis {eur(s.totalSpentCents)} dans la machine, dont {eur(me.weeklySpentCents)} cette semaine.</p>
          <p className="z-sign">@{me.username}, lecteur depuis {since}</p>
          <Tape className="t1" />
        </article>
        <aside className="z-reply">
          <p className="z-hand">La rédac&apos; répond :</p>
          <p className="z-pen">
            {limit != null ? `Ton plafond : ${eur(limit)} par semaine. ` : "Pas de plafond réglé. "}
            {me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date() ? `Pause en cours jusqu'au ${new Date(me.selfExcludedUntil).toLocaleDateString("fr-FR")}. ` : ""}
            Si ça tourne trop, on lâche la photocopieuse un moment.
          </p>
          {limit != null && (
            <span className="z-gauge" aria-hidden="true"><i style={{ width: `${Math.min(100, (me.weeklySpentCents / Math.max(1, limit)) * 100)}%` }} /></span>
          )}
          <p className="z-reply-links">
            <Link href="/">Régler mon plafond, faire une pause</Link>
            <Link href="/legal/jeu-responsable">Jeu responsable</Link>
          </p>
        </aside>
      </Page>

      <Page side="right" folio={folio + 1} className="z-setlist-page">
        <div className="z-setlist">
          <h2 className="z-marker-title">Setlist</h2>
          {rows === null && <p className="z-pen">…</p>}
          {rows && rows.length === 0 && <p className="z-pen">Rien tiré pour l&apos;instant.</p>}
          <ol>
            {(rows ?? []).map((r) => (
              <li key={r.id} style={{ "--tc": r.rarity.color, "--rot": `${(rnd(hash(r.id), 1) - 0.5) * 1.6}deg` } as CSSProperties}>
                <span className="z-sl-day">{day.format(new Date(r.at))}</span>
                <span className="z-sl-title">{no(r.photo.number)} {r.photo.title}</span>
                <span className="z-sl-tier">{r.rarity.label}</span>
                <span className="z-sl-what">{r.isNew ? <em>new !</em> : creditedOr(r, (n) => `+${n} éclats`, "double")}</span>
                <span className="z-sl-case">{caseLine(r.caseName)}{r.bundle > 1 ? " ×10" : ""}</span>
              </li>
            ))}
          </ol>
        </div>
      </Page>
    </div>
  );
}

/* ---------- Withdrawal waiver (required before the first paid opening) ---------- */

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
    <div className="z-modal-wrap" role="dialog" aria-modal="true" aria-labelledby="z-waiver-title">
      <div className="z-flyer">
        <Tape className="t1" /><Tape className="t2" />
        <Ransom as="h2" text="Avant la 1re copie" />
        <span id="z-waiver-title" className="z-sr">Avant la première copie</span>
        <p className="z-typed">Ta copie t&apos;est livrée dès qu&apos;elle sort de la machine. Pour l&apos;avoir tout de suite, la loi te demande de renoncer au délai de rétractation de 14 jours.</p>
        <label className="z-tick">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span className="z-box" aria-hidden="true" />
          <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
        </label>
        <div className="z-flyer-actions">
          <button className="z-btn" onClick={onCancel}>Annuler</button>
          <button className="z-btn z-btn-ink" disabled={!ticked || busy} onClick={ok} autoFocus={false}>Continuer</button>
        </div>
      </div>
    </div>
  );
}
