"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, PITY_DISABLED, tierOf, type CaseData, type Collection, type HistoryItem, type MarketCase, type MyCollection, type Photo, type Profile } from "../types";
import { eur, frameNo, Media } from "../lab/shared";
import { Saleroom, type Sale } from "./saleroom";
import { artist, catalogueOrder, chance, double, lotName, hrefOf, ordinal, paddle, parseRoute, roman, saleNo, today, type Route } from "./shared";

const NAV: { route: Route; label: string; key: Route["v"][] }[] = [
  { route: { v: "catalogue" }, label: "Catalogue", key: ["catalogue", "lot"] },
  { route: { v: "collection", slug: null }, label: "Collection", key: ["collection"] },
  { route: { v: "pv" }, label: "Procès-verbaux", key: ["pv"] },
];

/** The saleroom: OnlyCase as an auction house. Cases are lots of the catalogue, an opening is an adjudication, the collection hangs as an inventory. */
export function Vente() {
  const [route, setRoute] = useState<Route>({ v: "catalogue" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [sale, setSale] = useState<Sale | null>(null);
  const [waiver, setWaiver] = useState<Sale | null>(null);
  /** Bumped after each sale, so screens reload what changed (collection, guarantee, tokens). */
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
  useEffect(() => {
    if (me && me !== "out") api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
  }, [me]);

  if (me === null) return <div className="vente" aria-busy="true" />;
  if (me === "out") return <div className="vente"><Door onIn={loadMe} /></div>;

  const order = catalogueOrder(cases ?? []);
  const start = (s: Omit<Sale, "id">) => {
    const next = { ...s, id: crypto.randomUUID() };
    if (s.kind === "open" && !me.withdrawalWaived) setWaiver(next); else setSale(next);
  };
  const finish = () => { setSale(null); setVersion((v) => v + 1); void loadMe(); };

  return (
    <div className="vente">
      <header className="v-head">
        <p className="v-running">
          <span>Vente n° {saleNo()}</span><span>Art photographique</span><span>{today()}</span>
        </p>
        <div className="v-bar">
          <a className="v-house" href={hrefOf({ v: "catalogue" })}>
            <span className="v-house-name">OnlyCase</span>
            <span className="v-house-sub">Hôtel des ventes</span>
          </a>
          <nav className="v-nav" aria-label="Salle des ventes">
            {NAV.map((n) => (
              <a key={n.label} href={hrefOf(n.route)} aria-current={n.key.includes(route.v) ? "page" : undefined}>{n.label}</a>
            ))}
          </nav>
          <p className="v-paddle" title={`@${me.username}`}>
            <span className="v-paddle-card"><small>Carton</small><b>{paddle(me.username)}</b></span>
            <span className="v-tokens"><b>{me.stats.shards}</b> jetons de vacation</span>
          </p>
        </div>
      </header>

      <main className="v-main">
        {route.v === "catalogue" && (cases ? <Catalogue order={order} /> : <Wait>Impression du catalogue</Wait>)}
        {route.v === "lot" && <Lot key={route.slug} slug={route.slug} lot={order.lotOf.get(route.slug) ?? 0} me={me} version={version} onSale={start} />}
        {route.v === "collection" && <Inventory slug={route.slug} version={version} onSale={start} />}
        {route.v === "pv" && <Records me={me} />}
      </main>

      <footer className="v-foot">
        <p className="v-foot-legal">
          Mise en scène d&apos;un tirage aléatoire de photos numériques, sans enchère réelle ni revente : les pièces n&apos;ont aucune valeur monétaire.
          Réservé aux majeurs.
        </p>
        <p className="v-foot-links">
          <span>18+</span>
          <Link href="/legal/jeu-responsable">Jeu responsable</Link>
          <Link href="/legal/cgv">Conditions de vente</Link>
          <Link href="/">Revenir à l&apos;app actuelle</Link>
        </p>
      </footer>

      {waiver && <Conditions onCancel={() => setWaiver(null)} onOk={() => { const s = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); setSale(s); }} />}
      {sale && (
        <Saleroom
          key={sale.id}
          sale={sale}
          onClose={finish}
          onAgain={() => { setVersion((v) => v + 1); setSale({ ...sale, id: crypto.randomUUID() }); }}
          onInventory={() => { finish(); location.hash = hrefOf({ v: "collection", slug: sale.seriesSlug }); }}
        />
      )}
    </div>
  );
}

/** Amounts in the grotesk: the Didone's euro sign is all hairlines and reads as a C. */
function Eur({ cents }: { cents: number }) {
  return <span className="v-eur">{eur(cents)}</span>;
}

function Wait({ children }: { children: React.ReactNode }) {
  return <p className="v-wait">{children}…</p>;
}

/** A page number at the foot of a section, as in the printed catalogue. */
function Folio({ n }: { n: number }) {
  return <p className="v-folio" aria-hidden="true">{n}</p>;
}

/* ---------- Signed out ---------- */

function Door({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  return (
    <section className="v-door">
      <p className="v-smallcaps">Hôtel des ventes OnlyCase</p>
      <h1 className="v-door-title">Exposition publique<br /><i>et vacation</i></h1>
      <p className="v-door-date">{today().toLowerCase()}, à partir de quatorze heures</p>
      <div className="v-door-actions">
        <button className="v-btn" disabled={busy} onClick={enter}>Retirer un carton<small>compte de test local</small></button>
        <Link className="v-btn ghost" href="/">Se connecter</Link>
      </div>
      <p className="v-door-fine">Entrée réservée aux personnes majeures.</p>
    </section>
  );
}

/* ---------- The catalogue ---------- */

type Order = ReturnType<typeof catalogueOrder>;

function Catalogue({ order }: { order: Order }) {
  const { sorted, sessions } = order;
  const cover = sorted.find((c) => c.series.coverUrl);
  return (
    <>
      <section className="v-cover">
        <div className="v-cover-text">
          <p className="v-smallcaps">OnlyCase · Hôtel des ventes</p>
          <h1 className="v-cover-title">Art<br /><i>photographique</i></h1>
          <p className="v-cover-sub">Tirages uniques et séries d&apos;auteurs</p>
          <dl className="v-cover-facts">
            <div><dt>Vacation</dt><dd>{today().toLowerCase()}</dd></div>
            <div><dt>Lots</dt><dd>{sorted.length}</dd></div>
            <div><dt>Artistes</dt><dd>{sessions.length}</dd></div>
          </dl>
        </div>
        {cover?.series.coverUrl && (
          <figure className="v-cover-plate">
            <div className="v-frame"><img src={cover.series.coverUrl} alt="" draggable={false} /></div>
            <figcaption>Lot {order.lotOf.get(cover.slug)}, {cover.series.title} (détail)</figcaption>
          </figure>
        )}
        <Folio n={1} />
      </section>

      <section className="v-order">
        <h2 className="v-section-title">Ordre des vacations</h2>
        <ol>
          {sessions.map((s, i) => (
            <li key={s.handle}>
              <span className="v-order-n">{ordinal(i)} vacation</span>
              <span className="v-order-name">{s.name}</span>
              <span className="v-leader" aria-hidden="true" />
              <a href={`#lots-${s.handle}`} className="v-order-lots">
                {s.lots.length > 1 ? `lots ${s.lots[0].lot} à ${s.lots[s.lots.length - 1].lot}` : `lot ${s.lots[0].lot}`}
              </a>
            </li>
          ))}
        </ol>
        <Folio n={2} />
      </section>

      {sessions.map((s, i) => (
        <section key={s.handle} className="v-session" id={`lots-${s.handle}`}>
          <header className="v-session-head">
            <p className="v-smallcaps">{ordinal(i)} vacation</p>
            <h2>{s.name}</h2>
          </header>
          <ol className="v-lots">
            {s.lots.map(({ lot, c }) => <LotEntry key={c.slug} lot={lot} c={c} />)}
          </ol>
          <Folio n={3 + i} />
        </section>
      ))}
    </>
  );
}

/** One lot in the catalogue list: plate on the left, the notice on the right. */
function LotEntry({ lot, c }: { lot: number; c: MarketCase }) {
  return (
    <li className="v-lot">
      <a href={hrefOf({ v: "lot", slug: c.slug })}>
        <span className="v-lot-n">{lot}</span>
        <figure className="v-lot-plate">
          <div className="v-frame small">{c.series.coverUrl ? <img src={c.series.coverUrl} alt="" loading="lazy" draggable={false} /> : <span className="v-frame-void" />}</div>
          <figcaption>Pl. {roman(lot)}</figcaption>
        </figure>
        <div className="v-lot-notice">
          <h3><i>{c.series.title}</i></h3>
          <p className="v-lot-meta">{lotName(c.name)}. Suite de {c.series.photoCount} photographies numériques, dont {c.tiers.filter((t) => t.count).map((t) => `${t.count} ${t.label.toLowerCase()}`).join(", ")}.</p>
          <p className="v-lot-price"><span>Frais d&apos;adjudication</span><span className="v-leader" aria-hidden="true" /><b><Eur cents={c.priceCents} /></b></p>
        </div>
      </a>
    </li>
  );
}

/* ---------- One lot (a case) ---------- */

function Lot({ slug, lot, me, version, onSale }: { slug: string; lot: number; me: Profile; version: number; onSale: (s: Omit<Sale, "id">) => void }) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, version]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);

  if (err) return <Wait>{err}</Wait>;
  if (!d) return <Wait>Recherche du lot</Wait>;

  const blocked = !d.case.active || !!me.selfExcludedUntil;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const sell = (quantity: 1 | 10) => onSale({
    kind: "open", slug: d.case.slug, quantity, lot, seriesSlug: d.series.slug, seriesTitle: d.series.title, caseName: d.case.name,
    artist: artist(d.creator.displayName), tiers: d.rarities.map((r) => ({ label: r.label, color: r.color, rate: r.consolidatedRate })), pieces: d.series.photoCount,
  });

  return (
    <article className="v-spread">
      <a className="v-back" href={hrefOf({ v: "catalogue" })}>Retour au catalogue</a>
      <div className="v-spread-grid">
        <figure className="v-spread-plate">
          <div className="v-frame">{d.series.coverUrl ? <img src={d.series.coverUrl} alt={d.series.title} draggable={false} /> : <span className="v-frame-void" />}</div>
          <figcaption>Pl. {roman(lot || 1)}</figcaption>
        </figure>

        <div className="v-spread-notice">
          <p className="v-lot-big" aria-label={`Lot ${lot}`}>{lot}</p>
          <p className="v-smallcaps">{artist(d.creator.displayName)}</p>
          <h1 className="v-spread-title"><i>{d.series.title}</i></h1>
          <p className="v-prose">
            {lotName(d.case.name)}. Suite de {d.series.photoCount} photographies numériques, tirées à l&apos;unité au hasard.
            {d.series.description ? ` ${d.series.description}` : ""}
          </p>
          <dl className="v-specs">
            <div><dt>Provenance</dt><dd>Atelier de l&apos;artiste, {artist(d.creator.displayName)}</dd></div>
            <div><dt>Dimensions</dt><dd>{d.series.photoCount} pièces{d.collection ? `, dont ${d.collection.owned} déjà en votre collection` : ""}</dd></div>
            <div><dt>Frais d&apos;adjudication</dt><dd><Eur cents={d.case.priceCents} /> la pièce, <Eur cents={d.case.bundlePriceCents} /> le lot de dix{discount > 0 ? ` (−${discount} %)` : ""}</dd></div>
          </dl>

          <table className="v-estimates">
            <caption>Estimations</caption>
            <thead><tr><th scope="col">Rareté</th><th scope="col">Pièces</th><th scope="col">Chance par adjudication</th></tr></thead>
            <tbody>
              {d.rarities.map((r) => (
                <tr key={r.key}>
                  <th scope="row"><i className="v-swatch" style={{ background: r.color }} />{r.label}</th>
                  <td>{r.photoCount}</td>
                  <td>{chance(r.consolidatedRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.me && <Guarantees d={d} />}

          <div className="v-bid">
            <button className="v-btn" disabled={blocked} onClick={() => sell(1)}>Ouvrir la vente<small>une pièce, <Eur cents={d.case.priceCents} /></small></button>
            <button className="v-btn ghost" disabled={blocked} onClick={() => sell(10)}>Vente en lot<small>dix pièces, <Eur cents={d.case.bundlePriceCents} /></small></button>
          </div>
          {me.selfExcludedUntil && <p className="v-fine">Pause en cours jusqu&apos;au {new Date(me.selfExcludedUntil).toLocaleDateString("fr-FR")} : la salle vous est fermée.</p>}
          <p className="v-fine">
            Chaque adjudication est un tirage aléatoire livré immédiatement ; vous renoncez au droit de rétractation (<Link href="/legal/cgv">conditions de vente</Link>).
            Les pièces n&apos;ont aucune valeur monétaire (<Link href="/legal/jeu-responsable">probabilités, jeu responsable</Link>). Paiement simulé en local.
          </p>
        </div>
      </div>

      <section className="v-raisonne">
        <h2 className="v-section-title">Catalogue raisonné de la suite</h2>
        {col ? <Raisonne photos={col.photos} tiers={col.tiers} previews={d.previews} /> : <Wait>Inventaire en cours</Wait>}
      </section>
      <Folio n={10 + lot} />
    </article>
  );
}

/** Pity guarantees, written as conditions of sale. */
function Guarantees({ d }: { d: CaseData }) {
  const me = d.me!;
  const rows = [
    { label: d.guaranteeTier.label, every: d.pity.rareEvery, left: me.rareGuaranteedIn },
    { label: d.topTier.label, every: d.pity.hard, left: me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED);
  if (!rows.length) return null;
  return (
    <ul className="v-guarantee">
      {rows.map((r) => (
        <li key={r.label}>
          Une pièce <i>{r.label.toLowerCase()}</i> vous est garantie au plus tard dans <b>{r.left}</b> {r.left > 1 ? "adjudications" : "adjudication"}.
        </li>
      ))}
    </ul>
  );
}

/** Every piece of a series, numbered: a small plate when owned, a blurred teaser or a blank otherwise. */
function Raisonne({ photos, tiers, previews }: { photos: Photo[]; tiers: Collection["tiers"]; previews: CaseData["previews"] }) {
  const teaser = new Map(previews.map((p) => [p.id, p.previewUrl]));
  return (
    <ol className="v-raisonne-list">
      {photos.map((p) => {
        const t = tierOf(tiers, p.rarity);
        const src = !p.removed && p.quantity > 0 ? p.thumbUrl ?? p.imageUrl : null;
        const blur = !src ? teaser.get(p.id) : undefined;
        return (
          <li key={p.id} className={src ? "owned" : ""}>
            <span className="v-r-n">{p.number}{p.isBonus ? " bis" : ""}</span>
            <span className="v-r-thumb">{src ? <Media src={src} kind={p.thumbUrl ? "image" : p.kind} alt="" /> : blur ? <img className="blur" src={blur} alt="" draggable={false} /> : null}</span>
            <span className="v-r-title">{src || blur ? <i>{p.title}</i> : <i className="v-unknown">Œuvre non décrite</i>}</span>
            <span className="v-r-tier"><i className="v-swatch" style={{ background: t.color }} />{t.label}</span>
            <span className="v-r-state">{p.quantity > 1 ? `${p.quantity} exemplaires` : p.quantity === 1 ? "en collection" : "—"}</span>
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- The collection, hung as a museum inventory ---------- */

function Inventory({ slug, version, onSale }: { slug: string | null; version: number; onSale: (s: Omit<Sale, "id">) => void }) {
  const [list, setList] = useState<MyCollection[] | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [view, setView] = useState<Photo | null>(null);

  useEffect(() => {
    api<{ collections: MyCollection[]; first: Collection | null }>(`/api/me/collections${slug ? "" : "?first=1"}`)
      .then((r) => { setList(r.collections); if (!slug) setCol(r.first); })
      .catch(() => setList([]));
  }, [slug, version]);
  useEffect(() => {
    if (slug) api<Collection>(`/api/series/${slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [slug, version]);
  useEffect(() => {
    if (!view) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setView(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view]);

  if (!list) return <Wait>Ouverture des réserves</Wait>;
  if (!list.length) {
    return (
      <section className="v-empty">
        <h1 className="v-page-title"><i>Votre collection</i></h1>
        <p className="v-prose">Les murs sont nus. Chaque pièce adjugée viendra s&apos;y accrocher, à sa place dans sa suite.</p>
        <a className="v-btn" href={hrefOf({ v: "catalogue" })}>Consulter le catalogue</a>
      </section>
    );
  }
  const active = slug ?? list[0].slug;

  return (
    <section className="v-inventory">
      <header className="v-page-head">
        <p className="v-smallcaps">Inventaire</p>
        <h1 className="v-page-title"><i>Votre collection</i></h1>
      </header>
      <nav className="v-rooms" aria-label="Salles">
        {list.map((c, i) => (
          <a key={c.slug} href={hrefOf({ v: "collection", slug: c.slug })} aria-current={c.slug === active ? "page" : undefined}>
            <span className="v-room-n">Salle {roman(i + 1)}</span>
            <span className="v-room-name"><i>{c.title}</i></span>
            <span className="v-room-count">{c.owned} / {c.total}</span>
          </a>
        ))}
      </nav>

      {col && (
        <div className="v-wall">
          <header className="v-wall-head">
            <h2><i>{col.series.title}</i></h2>
            <p className="v-smallcaps">{col.owned} pièces sur {col.total}{col.completedAt ? " · suite complète" : ""} · {col.shardBalance} jetons de vacation</p>
          </header>
          <ol className="v-hang">
            {col.photos.map((p) => {
              const t = tierOf(col.tiers, p.rarity);
              const src = !p.removed && p.quantity > 0 ? p.thumbUrl ?? p.imageUrl : null;
              return (
                <li key={p.id} className={src ? "hung" : "vacant"}>
                  {src ? (
                    <button className="v-frame" onClick={() => setView(p)} aria-label={`Voir ${p.title}`}>
                      <Media src={src} kind={p.thumbUrl ? "image" : p.kind} alt="" />
                    </button>
                  ) : (
                    <div className="v-frame vacant"><span>Emplacement vacant</span></div>
                  )}
                  <div className="v-cartel">
                    <b>{p.number}{p.isBonus ? " bis" : ""}. {src ? <i>{p.title}</i> : <i>Non acquise</i>}</b>
                    <span><i className="v-swatch" style={{ background: t.color }} />{t.label}{p.quantity > 1 ? `, ${p.quantity} exemplaires` : ""}</span>
                  </div>
                </li>
              );
            })}
          </ol>
          {col.craftCases.length > 0 && (
            <div className="v-tokens-sale">
              <h3 className="v-smallcaps">Vacation aux jetons</h3>
              {col.craftCases.map((k) => (
                <button key={k.slug} className="v-btn ghost" disabled={col.shardBalance < k.cost}
                  onClick={() => onSale({ kind: "craft", slug: k.slug, quantity: 1, lot: 0, seriesSlug: col.series.slug, seriesTitle: col.series.title, caseName: k.name, artist: "", tiers: col.tiers.map((x) => ({ label: x.label, color: x.color, rate: null })), pieces: col.total })}>
                  {lotName(k.name)}<small>{k.cost} jetons{col.shardBalance < k.cost ? `, il en manque ${k.cost - col.shardBalance}` : ""}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {view?.imageUrl && (
        <div className="v-viewing" role="dialog" aria-modal="true" aria-label={view.title} onClick={() => setView(null)}>
          <figure>
            <div className="v-frame big"><Media src={view.imageUrl} kind={view.kind} alt={view.title} /></div>
            <figcaption><b>{view.number}. <i>{view.title}</i></b><span>{tierOf(col?.tiers ?? [], view.rarity).label}{view.quantity > 1 ? `, ${view.quantity} exemplaires` : ""}</span></figcaption>
          </figure>
        </div>
      )}
    </section>
  );
}

/* ---------- Procès-verbaux (profile and history) ---------- */

type Line = HistoryItem & { caseName: string };
const when = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

function Records({ me }: { me: Profile }) {
  const [rows, setRows] = useState<Line[] | null>(null);
  useEffect(() => { api<{ openings: Line[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, []);
  const s = me.stats;
  const limit = me.weeklySpendLimitCents;
  return (
    <section className="v-records">
      <header className="v-page-head">
        <p className="v-smallcaps">Carton n° {paddle(me.username)} · @{me.username} · inscrit depuis {new Date(me.memberSince).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })}</p>
        <h1 className="v-page-title"><i>Procès<span className="v-hyphen">-</span>verbaux</i></h1>
      </header>
      <dl className="v-tally">
        <div><dt>Adjudications</dt><dd>{s.openings}</dd></div>
        <div><dt>Pièces distinctes</dt><dd>{s.distinctPhotos}<small> / {s.totalPhotos}</small></dd></div>
        <div><dt>Suites complètes</dt><dd>{s.completedSeries}</dd></div>
        <div><dt>Jetons de vacation</dt><dd>{s.shards}</dd></div>
        <div><dt>Frais réglés</dt><dd><Eur cents={s.totalSpentCents} /></dd></div>
      </dl>
      <p className="v-limit">
        Cette semaine, <b><Eur cents={me.weeklySpentCents} /></b>{limit != null ? <> sur un plafond de <b><Eur cents={limit} /></b></> : ", sans plafond fixé"}.{" "}
        <Link href="/">Fixer un plafond, faire une pause</Link>
      </p>
      <div className="v-ledger-wrap">
        <table className="v-ledger">
          <thead><tr><th scope="col">PV</th><th scope="col">Date</th><th scope="col">Vacation</th><th scope="col">Désignation</th><th scope="col">Rareté</th><th scope="col">Observations</th></tr></thead>
          <tbody>
            {(rows ?? []).map((r) => (
              <tr key={r.id}>
                <td>{String(r.nonce).padStart(5, "0")}</td>
                <td>{when.format(new Date(r.at))}</td>
                <td>{lotName(r.caseName)}{r.bundle > 1 ? <small> (en lot)</small> : null}</td>
                <td>{frameNo(r.photo.number)}. <i>{r.photo.title}</i></td>
                <td><i className="v-swatch" style={{ background: r.rarity.color }} />{r.rarity.label}</td>
                <td>{r.isNew ? "Entrée en collection" : double(r.shardsGained)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows && rows.length === 0 && <Wait>Aucun procès-verbal pour l&apos;instant</Wait>}
    </section>
  );
}

/* ---------- Conditions of sale (withdrawal waiver, required before the first paid sale) ---------- */

function Conditions({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ok = async () => {
    setBusy(true);
    try { await api("/api/me/withdrawal-waiver", { method: "POST" }); onOk(); } catch { setBusy(false); }
  };
  return (
    <div className="v-modal" role="dialog" aria-modal="true" aria-labelledby="v-cond-title">
      <div className="v-conditions">
        <p className="v-smallcaps">Avant la première vacation</p>
        <h2 id="v-cond-title"><i>Conditions de la vente</i></h2>
        <p>La pièce adjugée vous est remise sur-le-champ, sous forme numérique. Pour la recevoir sans attendre, la loi vous demande de renoncer au délai de rétractation de quatorze jours.</p>
        <label className="v-check">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
        </label>
        <div className="v-modal-actions">
          <button className="v-btn ghost" onClick={onCancel}>Se retirer</button>
          <button className="v-btn" disabled={!ticked || busy} onClick={ok}>Entrer en salle</button>
        </div>
      </div>
    </div>
  );
}
