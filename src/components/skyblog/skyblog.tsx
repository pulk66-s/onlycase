"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api, PITY_DISABLED, tierOf, type CaseData, type Collection, type CraftCase, type HistoryItem, type MarketCase, type Photo, type Profile, type RecoCase, type RecoReason } from "../types";
import { eur, frameNo, pct } from "../lab/shared";
import { Album, AlbumGrid, Lightbox } from "./album";
import { Avatar, blogUrl, Box, hrefOf, Marquee, nameOf, Odometer, parseRoute, postedAt, SKINS, skinOf, Sparkles, Star, useLocal, variantOf, type Route, type SkinId } from "./kit";
import { Post, type Job } from "./post";
import { creditedOr } from "@/lib/draw/duplicates";

type Line = HistoryItem & { caseName: string };
type Blogger = { handle: string; name: string; cases: MarketCase[] };

/** OnlyCase as a 2006 teen blog platform: every creator has a blog, every case is an article, a draw is a comment. */
export function Skyblog() {
  const [route, setRoute] = useState<Route>({ v: "home" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [reco, setReco] = useState<RecoCase[]>([]);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [waiver, setWaiver] = useState<Job | null>(null);
  /** Bumped after each comment, so screens reload what changed (album, pity, paillettes). */
  const [version, setVersion] = useState(0);
  const [mySkin, setMySkin] = useLocal<SkinId>("skb-skin", "rose");

  useEffect(() => {
    const sync = () => setRoute(parseRoute(location.hash));
    queueMicrotask(sync);
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [route]);

  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);
  const signedIn = me !== null && me !== "out";
  useEffect(() => {
    if (!signedIn) return;
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => {});
  }, [signedIn]);
  useEffect(() => {
    if (signedIn) api<{ openings: Line[] }>("/api/me/history").then((r) => setLines(r.openings)).catch(() => setLines([]));
  }, [signedIn, version]);

  const bloggers = useMemo(() => {
    const m = new Map<string, Blogger>();
    for (const c of cases ?? []) {
      const b = m.get(c.creator.handle) ?? { handle: c.creator.handle, name: nameOf(c.creator.displayName), cases: [] };
      b.cases.push(c);
      m.set(c.creator.handle, b);
    }
    return [...m.values()];
  }, [cases]);

  if (me === null) return <div className={`skb skb-sk-${mySkin} skb-loading`} aria-busy="true"><p className="skb-wait">chargement de ton blog...</p></div>;
  if (me === "out") return <div className={`skb skb-sk-rose`}><Door onIn={loadMe} /></div>;

  const post = (j: Omit<Job, "id">) => {
    const next = { ...j, id: crypto.randomUUID() };
    if (j.kind === "open" && !me.withdrawalWaived) setWaiver(next); else setJob(next);
  };
  const finish = () => { setJob(null); setVersion((v) => v + 1); void loadMe(); };

  // A blog or an article wears its creator's skin; the portal and my pages wear mine.
  const caseOfRoute = route.v === "article" ? cases?.find((c) => c.slug === route.slug) : undefined;
  const skinHandle = route.v === "blog" ? route.handle : caseOfRoute?.creator.handle;
  const skin = skinHandle ? skinOf(skinHandle) : mySkin;
  const comsOn = (caseName: string) => (lines ?? []).filter((l) => l.caseName === caseName);

  return (
    <div className={`skb skb-sk-${skin}`}>
      <SparkleTrail />
      <header className="skb-bar">
        <a className="skb-logo" href={hrefOf({ v: "home" })} aria-label="onlyblog, accueil"><Star />only<b>blog</b></a>
        <nav className="skb-bar-nav" aria-label="onlyblog">
          <a href={hrefOf({ v: "home" })} aria-current={route.v === "home" ? "page" : undefined}>Accueil</a>
          <a href={hrefOf({ v: "album", slug: null })} aria-current={route.v === "album" ? "page" : undefined}>Mon album</a>
          <a href={hrefOf({ v: "profil" })} aria-current={route.v === "profil" ? "page" : undefined}>Mon profil</a>
        </nav>
        <p className="skb-bar-me">
          <span className="skb-online" aria-hidden="true" />
          <b>@{me.username}</b>
          <span className="skb-bar-pail"><Star />{me.stats.shards} paillettes</span>
        </p>
      </header>

      <div className="skb-page">
        {route.v === "home" && <Home me={me} skin={mySkin} bloggers={bloggers} cases={cases} reco={reco} lines={lines} />}
        {route.v === "blog" && <Blog key={route.handle} handle={route.handle} me={me} bloggers={bloggers} lines={lines} />}
        {route.v === "article" && <Article key={route.slug} slug={route.slug} me={me} version={version} coms={caseOfRoute ? comsOn(caseOfRoute.name) : null} onPost={post} />}
        {route.v === "album" && (
          <Album
            slug={route.slug}
            version={version}
            onCraft={(k: CraftCase, c: Collection) => post({ kind: "craft", slug: k.slug, quantity: 1, seriesSlug: c.series.slug, seriesTitle: c.series.title, caseName: k.name, priceCents: null })}
          />
        )}
        {route.v === "profil" && <Profil me={me} lines={lines} skin={mySkin} onSkin={setMySkin} />}
      </div>

      <footer className="skb-foot">
        <p>
          <span className="skb-18">18+</span>
          <Link href="/legal/jeu-responsable">Jeu responsable</Link>
          <Link href="/legal/cgv">CGV</Link>
          <Link href="/">Revenir à l&apos;app actuelle</Link>
        </p>
        <p className="skb-foot-small">© 2006-2026 onlyblog · site optimisé pour 1024x768 · tirages au hasard, sans valeur monétaire</p>
      </footer>

      {waiver && <Waiver onCancel={() => setWaiver(null)} onOk={() => { const j = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); setJob(j); }} />}
      {job && (
        <Post
          key={job.id}
          job={job}
          username={me.username}
          onClose={finish}
          onAgain={() => { setVersion((v) => v + 1); setJob({ ...job, id: crypto.randomUUID() }); }}
          onAlbum={() => { finish(); location.hash = hrefOf({ v: "album", slug: job.seriesSlug }); }}
        />
      )}
    </div>
  );
}

/* ---------- The glitter that follows the mouse ---------- */

function SparkleTrail() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!matchMedia("(pointer: fine)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let last = 0, n = 0;
    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - last < 45 || !box.current) return;
      last = now;
      const s = document.createElement("i");
      s.className = `skb-star skb-trail skb-trail-${n++ % 3}`;
      s.style.left = `${e.clientX + (Math.random() * 16 - 8)}px`;
      s.style.top = `${e.clientY + (Math.random() * 16 - 4)}px`;
      box.current.appendChild(s);
      setTimeout(() => s.remove(), 750);
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, []);
  return <div ref={box} className="skb-trail-box" aria-hidden="true" />;
}

/* ---------- Signed out ---------- */

function Door({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  return (
    <div className="skb-door">
      <p className="skb-logo skb-logo-big"><Star />only<b>blog</b></p>
      <Marquee>*~ BiENVeNuE ~* les blogs photo des créateurs ~* laisse un com ^^ *~</Marquee>
      <Box title="Connexion à ton blog" className="skb-door-box">
        <p className="skb-door-18"><span className="skb-18">18+</span> Réservé aux plus de 18 ans.</p>
        <div className="skb-door-actions">
          <button className="skb-btn skb-btn-big" disabled={busy} onClick={enter}>Entrer <small>(compte de test local)</small></button>
          <Link className="skb-link" href="/fr">J&apos;ai déjà un compte</Link>
        </div>
      </Box>
    </div>
  );
}

/* ---------- The portal ---------- */

const REASON: Record<RecoReason["kind"], (r: RecoReason) => string> = {
  continue: (r) => (r.kind === "continue" ? `à finir (${r.owned}/${r.total})` : ""),
  creator: () => "tu suis ce blog",
  trending: () => "ça buzz",
  new: () => "tout nouveau",
};

function Home({ me, skin, bloggers, cases, reco, lines }: { me: Profile; skin: SkinId; bloggers: Blogger[]; cases: MarketCase[] | null; reco: RecoCase[]; lines: Line[] | null }) {
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(12);
  const [favs] = useLocal<string[]>("skb-favs", []);
  if (!cases) return <p className="skb-wait">chargement des blogs...</p>;
  const needle = q.trim().toLowerCase();
  const found = needle ? bloggers.filter((b) => b.name.toLowerCase().includes(needle) || b.handle.includes(needle)) : bloggers;
  const recoSlugs = new Set(reco.map((r) => r.slug));
  const ordered = [...reco, ...cases.filter((c) => !recoSlugs.has(c.slug))];
  const reasons = new Map(reco.map((r) => [r.slug, r.reason]));

  return (
    <div className="skb-cols">
      <main className="skb-main">
        <Marquee>*~ BiENVeNuE sUr OnLyBLoG ~* {bloggers.length} blogs, {cases.length} articles ~* clique, kiffe, laisse un com ^^ *~</Marquee>

        <Box title="Les blogs" className="skb-blogs">
          <label className="skb-search">
            <span>Rechercher un blog :</span>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="pseudo du blog" />
          </label>
          <ul className="skb-blog-list">
            {found.map((b) => (
              <li key={b.handle}>
                <a href={hrefOf({ v: "blog", handle: b.handle })}>
                  <Avatar name={b.name} skin={skinOf(b.handle)} />
                  <span><b>{b.name}</b><small>{blogUrl(b.handle)}</small><small>{b.cases.length} article{b.cases.length > 1 ? "s" : ""}</small></span>
                </a>
              </li>
            ))}
          </ul>
          {found.length === 0 && <p className="skb-wait">Aucun blog ne s&apos;appelle comme ça :(</p>}
        </Box>

        <Box title="Les derniers articles">
          <ol className="skb-articles">
            {ordered.slice(0, shown).map((c) => <ArticleRow key={c.slug} c={c} reason={reasons.get(c.slug)} coms={(lines ?? []).filter((l) => l.caseName === c.name).length} />)}
          </ol>
          {shown < ordered.length && <button className="skb-btn skb-more" onClick={() => setShown(shown + 12)}>Articles suivants &gt;&gt;</button>}
        </Box>
      </main>

      <aside className="skb-side">
        <MeBox me={me} skin={skin} />
        <Box title="Compteur"><Odometer value={me.stats.openings} label={me.stats.openings > 1 ? "coms postés" : "com posté"} /></Box>
        <Box title="Mes blogs favoris">
          {favs.length ? (
            <ul className="skb-links">{favs.map((h) => { const b = bloggers.find((x) => x.handle === h); return b ? <li key={h}><a href={hrefOf({ v: "blog", handle: h })}>{b.name}</a></li> : null; })}</ul>
          ) : <p className="skb-muted">Pas encore de favoris. Sur un blog, clique « Ajouter à mes favoris ».</p>}
        </Box>
      </aside>
    </div>
  );
}

function MeBox({ me, skin }: { me: Profile; skin: SkinId }) {
  return (
    <Box title="Mon blog" className="skb-mebox">
      <div className="skb-mebox-id">
        <Avatar name={me.username} skin={skin} size="l" />
        <p><b>@{me.username}</b><small>{me.stats.distinctPhotos}/{me.stats.totalPhotos} photos</small><small><Star />{me.stats.shards} paillettes</small></p>
      </div>
      <p className="skb-mebox-links"><a href={hrefOf({ v: "album", slug: null })}>Mon album</a> · <a href={hrefOf({ v: "profil" })}>Mon profil</a></p>
    </Box>
  );
}

/** An article teaser, as it appears on a blog or on the portal. */
function ArticleRow({ c, reason, coms }: { c: MarketCase; reason?: RecoReason; coms: number }) {
  return (
    <li className={`skb-article-row skb-sig-${skinOf(c.creator.handle)}`}>
      <a className="skb-article-cover" href={hrefOf({ v: "article", slug: c.slug })} tabIndex={-1} aria-hidden="true">
        {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" loading="lazy" draggable={false} /> : <span />}
      </a>
      <div className="skb-article-text">
        <h3><a href={hrefOf({ v: "article", slug: c.slug })}>{c.series.title}</a> <span className="skb-variant">{variantOf(c.name)}</span></h3>
        <p className="skb-article-meta">par <a href={hrefOf({ v: "blog", handle: c.creator.handle })}>{nameOf(c.creator.displayName)}</a> · {c.series.photoCount} photos · <b>{eur(c.priceCents)}</b> le com</p>
        <p className="skb-article-tiers">{c.tiers.map((t) => <span key={t.label} style={{ "--tc": t.color } as CSSProperties}><i />{t.count} {t.label}</span>)}</p>
        <p className="skb-article-foot">
          {reason && <span className="skb-reason">{REASON[reason.kind](reason)}</span>}
          <a href={hrefOf({ v: "article", slug: c.slug })}>{coms} com{coms > 1 ? "s" : ""} de toi</a>
          <a href={hrefOf({ v: "article", slug: c.slug })}>Lire la suite &gt;&gt;</a>
        </p>
      </div>
    </li>
  );
}

/* ---------- A creator's blog ---------- */

type Note = { at: string; by: string; text: string };

function Blog({ handle, me, bloggers, lines }: { handle: string; me: Profile; bloggers: Blogger[]; lines: Line[] | null }) {
  const [favs, setFavs] = useLocal<string[]>("skb-favs", []);
  const [book, setBook] = useLocal<Note[]>(`skb-book-${handle}`, []);
  const [draft, setDraft] = useState("");
  const b = bloggers.find((x) => x.handle === handle);
  if (!bloggers.length) return <p className="skb-wait">chargement du blog...</p>;
  if (!b) return <Box title="Blog introuvable"><p>Ce blog n&apos;existe pas ou a été supprimé.</p><a className="skb-btn" href={hrefOf({ v: "home" })}>Retour à l&apos;accueil</a></Box>;
  const fav = favs.includes(handle);
  const friends = bloggers.filter((x) => x.handle !== handle).slice(0, 8);
  const photos = b.cases.reduce((n, c) => n + c.series.photoCount, 0);
  const series = new Set(b.cases.map((c) => c.series.slug)).size;

  return (
    <>
      <header className="skb-blog-head">
        <p className="skb-blog-url">{blogUrl(handle)}</p>
        <h1 className="skb-blog-title"><span className="skb-glitter">{b.name}</span><Sparkles n={7} seed={handle.length} /></h1>
        <Marquee>*~ BiENVeNuE sUr MoN BLoG ~* {series} série{series > 1 ? "s" : ""}, {photos} photos ~* lâche tes coms ^^ *~</Marquee>
      </header>
      <div className="skb-cols">
        <main className="skb-main">
          <ol className="skb-articles skb-articles-blog">
            {b.cases.map((c) => <ArticleRow key={c.slug} c={c} coms={(lines ?? []).filter((l) => l.caseName === c.name).length} />)}
          </ol>

          <Box title={`Livre d'or (${book.length})`} id="livre-dor">
            <form className="skb-book-form" onSubmit={(e) => { e.preventDefault(); const t = draft.trim(); if (!t) return; setBook([{ at: new Date().toISOString(), by: me.username, text: t }, ...book].slice(0, 50)); setDraft(""); }}>
              <label className="skb-field"><span>Un petit mot pour {b.name} :</span><textarea rows={2} maxLength={200} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="trop bi1 ton blog !!" /></label>
              <button className="skb-btn" type="submit" disabled={!draft.trim()}>Signer</button>
              <small className="skb-muted">gardé sur cet ordi seulement</small>
            </form>
            {book.length > 0 && (
              <ul className="skb-book">
                {book.map((n) => <li key={n.at}><b>@{n.by}</b> <small>le {postedAt(new Date(n.at))}</small><p>{n.text}</p></li>)}
              </ul>
            )}
          </Box>
        </main>

        <aside className="skb-side">
          <Box title="Le blogueur">
            <div className="skb-mebox-id">
              <Avatar name={b.name} skin={skinOf(handle)} size="l" />
              <p><b>{b.name}</b><small>@{handle}</small><small>{series} série{series > 1 ? "s" : ""} · {b.cases.length} article{b.cases.length > 1 ? "s" : ""}</small></p>
            </div>
            <div className="skb-blog-btns">
              <button className={`skb-btn${fav ? " is-on" : ""}`} aria-pressed={fav} onClick={() => setFavs(fav ? favs.filter((h) => h !== handle) : [...favs, handle])}>
                {fav ? "Dans mes favoris" : "Ajouter à mes favoris"}
              </button>
              <a className="skb-btn" href="#livre-dor" onClick={(e) => { e.preventDefault(); document.getElementById("livre-dor")?.scrollIntoView({ behavior: "smooth" }); }}>Signer le livre d&apos;or</a>
            </div>
          </Box>
          <Box title="Compteur"><Odometer value={photos} label="photos sur ce blog" /></Box>
          <Box title={`Mes amis (Top ${friends.length})`}>
            <ol className="skb-friends">
              {friends.map((f) => (
                <li key={f.handle}><a href={hrefOf({ v: "blog", handle: f.handle })}><Avatar name={f.name} skin={skinOf(f.handle)} size="s" /><span>{f.name}</span></a></li>
              ))}
            </ol>
          </Box>
          <Box title="Mes liens">
            <ul className="skb-links">
              <li><a href={hrefOf({ v: "home" })}>Tous les blogs</a></li>
              <li><Link href="/legal/jeu-responsable">Jeu responsable</Link></li>
              <li><Link href="/legal/cgv">CGV</Link></li>
            </ul>
          </Box>
        </aside>
      </div>
    </>
  );
}

/* ---------- An article (a case) ---------- */

function Article({ slug, me, version, coms, onPost }: { slug: string; me: Profile; version: number; coms: Line[] | null; onPost: (j: Omit<Job, "id">) => void }) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Photo | null>(null);
  const [kiffes, setKiffes] = useLocal<string[]>("skb-kiffes", []);
  const [shownComs, setShownComs] = useState(8);

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, version]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);

  if (err) return <Box title="Oups"><p>{err}</p><a className="skb-btn" href={hrefOf({ v: "home" })}>Retour à l&apos;accueil</a></Box>;
  if (!d) return <p className="skb-wait">chargement de l&apos;article...</p>;

  const excluded = me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date() ? me.selfExcludedUntil : null;
  const blocked = !d.case.active || !!excluded;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const job = (quantity: 1 | 10) => onPost({
    kind: "open", slug: d.case.slug, quantity, seriesSlug: d.series.slug, seriesTitle: d.series.title, caseName: d.case.name,
    priceCents: quantity === 10 ? d.case.bundlePriceCents : d.case.priceCents,
  });
  const kiffed = kiffes.includes(slug);
  const handle = d.creator.handle;

  return (
    <div className="skb-cols">
      <main className="skb-main">
        <p className="skb-crumbs"><a href={hrefOf({ v: "blog", handle })}>{blogUrl(handle)}</a> &gt; article</p>
        <article className="skb-box skb-article">
          <h1 className="skb-box-title skb-article-title"><Star />{d.series.title} <span className="skb-variant">{variantOf(d.case.name)}</span></h1>
          <div className="skb-box-body">
            <p className="skb-article-meta">par <a href={hrefOf({ v: "blog", handle })}>{nameOf(d.creator.displayName)}</a> · {d.series.photoCount} photos dans l&apos;album{d.collection ? ` · tu en as ${d.collection.owned}` : ""}</p>
            <figure className="skb-cover">
              {d.series.coverUrl ? <img src={d.series.coverUrl} alt={d.series.title} draggable={false} /> : <span className="skb-cover-blank">pas d&apos;image :(</span>}
              <Sparkles n={6} seed={d.series.photoCount} />
            </figure>
            {d.series.description && <p className="skb-article-desc">{d.series.description}</p>}

            <div className="skb-kiffe-row">
              <button className={`skb-kiffe${kiffed ? " is-on" : ""}`} aria-pressed={kiffed} onClick={() => setKiffes(kiffed ? kiffes.filter((s) => s !== slug) : [...kiffes, slug])}>
                <i aria-hidden="true" />{kiffed ? "Tu kiffes !" : "Kiffer"}
              </button>
              <span className="skb-muted">{coms?.length ? `${coms.length} com${coms.length > 1 ? "s" : ""} de toi sur cet article` : "Pas encore de com de toi ici"}</span>
            </div>

            <section className="skb-buy" aria-labelledby="skb-buy-title">
              <h2 id="skb-buy-title" className="skb-buy-title">Poster un com = tirer une photo au hasard</h2>
              {excluded && <p className="skb-warn">Tu as demandé une pause jusqu&apos;au {new Date(excluded).toLocaleDateString("fr-FR")}. Les coms sont bloqués d&apos;ici là.</p>}
              {!d.case.active && <p className="skb-warn">Article archivé : on ne peut plus poster de com.</p>}
              <div className="skb-buy-btns">
                <button className="skb-btn skb-btn-big" disabled={blocked} onClick={() => job(1)}>Poster 1 com <small>{eur(d.case.priceCents)}</small></button>
                <button className="skb-btn skb-btn-big skb-btn-alt" disabled={blocked} onClick={() => job(10)}>
                  10 coms d&apos;un coup <small>{eur(d.case.bundlePriceCents)}{discount > 0 ? ` (-${discount} %)` : ""}</small>
                </button>
              </div>
              <p className="skb-fine">
                Tirage au hasard, livré tout de suite : pas de délai de rétractation (<Link href="/legal/cgv">CGV</Link>). Sans valeur monétaire, chances détaillées ci-dessous et dans <Link href="/legal/jeu-responsable">Jeu responsable</Link>. Paiement simulé en local.
              </p>
            </section>

            <table className="skb-odds">
              <caption>Les chances</caption>
              <thead><tr><th scope="col">Rareté</th><th scope="col">Photos</th><th scope="col">Chance</th><th scope="col">Avec garantie</th></tr></thead>
              <tbody>
                {d.rarities.map((r) => (
                  <tr key={r.key} style={{ "--tc": r.color } as CSSProperties}>
                    <th scope="row"><i />{r.label}</th>
                    <td>{r.photoCount}</td><td>{pct(r.baseRate)}</td><td>{pct(r.consolidatedRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {d.me && <Hearts d={d} />}
          </div>
        </article>

        <Box title={col ? `Album de l'article : ${col.owned}/${col.total} photos` : "Album de l'article"}>
          {col ? <AlbumGrid photos={col.photos} tiers={col.tiers} previews={d.previews} onOpen={setOpen} /> : <p className="skb-wait">chargement...</p>}
        </Box>

        <Box title={`${coms?.length ?? 0} commentaire${(coms?.length ?? 0) > 1 ? "s" : ""}`}>
          {coms && coms.length > 0 ? (
            <>
              <ol className="skb-coms">
                {coms.slice(0, shownComs).map((l) => <Com key={l.id} l={l} username={me.username} />)}
              </ol>
              {shownComs < coms.length && <button className="skb-btn skb-more" onClick={() => setShownComs(shownComs + 8)}>Coms plus anciens &gt;&gt;</button>}
            </>
          ) : <p className="skb-muted">Aucun com pour l&apos;instant. Sois le 1er !</p>}
        </Box>
      </main>

      <aside className="skb-side">
        <Box title="Le blogueur">
          <div className="skb-mebox-id">
            <Avatar name={nameOf(d.creator.displayName)} skin={skinOf(handle)} size="l" />
            <p><b>{nameOf(d.creator.displayName)}</b><small>@{handle}</small></p>
          </div>
          <a className="skb-btn" href={hrefOf({ v: "blog", handle })}>Voir son blog</a>
        </Box>
        {d.collection && (
          <Box title="Ma progression">
            <p className="skb-progress-text"><b>{d.collection.owned}</b>/{d.collection.total} photos{d.collection.completedAt ? " · COMPLET !!" : ""}</p>
            <div className="skb-progress" aria-hidden="true"><i style={{ width: `${(d.collection.owned / Math.max(1, d.collection.total)) * 100}%` }} /></div>
            <p className="skb-muted"><Star />{d.collection.shardBalance} paillettes dans cette série</p>
            <a className="skb-link" href={hrefOf({ v: "album", slug: d.series.slug })}>Voir dans mon album</a>
          </Box>
        )}
      </aside>

      {open && col && <Lightbox photo={open} tier={tierOf(col.tiers, open.rarity)} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** The pity guarantee as a row of hearts filling up, one per com. */
function Hearts({ d }: { d: CaseData }) {
  const me = d.me!;
  const rows = [
    { label: d.guaranteeTier.label, color: d.guaranteeTier.color, every: d.pity.rareEvery, left: me.rareGuaranteedIn },
    { label: d.topTier.label, color: d.topTier.color, every: d.pity.hard, left: me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED);
  if (!rows.length) return null;
  return (
    <div className="skb-hearts">
      {rows.map((r) => {
        const cells = Math.min(r.every, 40);
        const filled = Math.round(((r.every - r.left) / r.every) * cells);
        return (
          <div key={r.label} style={{ "--tc": r.color } as CSSProperties}>
            <p>Encore <b>{r.left}</b> com{r.left > 1 ? "s" : ""} et une <b className="skb-tier-word">{r.label}</b> est garantie</p>
            <span className="skb-heart-row" aria-hidden="true">{Array.from({ length: cells }, (_, i) => <i key={i} className={i < filled ? "is-on" : ""} />)}</span>
          </div>
        );
      })}
    </div>
  );
}

/** A past draw, shown as a comment under the article. */
function Com({ l, username, withCase = false }: { l: Line; username: string; withCase?: boolean }) {
  return (
    <li className="skb-com" style={{ "--tc": l.rarity.color } as CSSProperties}>
      <p className="skb-com-head"><b>@{username}</b> <small>le {postedAt(new Date(l.at))}{l.bundle > 1 ? " · en x10" : ""}</small></p>
      <p className="skb-com-body">
        {withCase && <><span className="skb-muted">{l.caseName}</span><br /></>}
        a eu la <b>#{frameNo(l.photo.number)} {l.photo.title}</b> <span className="skb-com-tier"><i />{l.rarity.label}</span>{" "}
        {l.isNew ? <em className="skb-com-new">NOUVELLE !</em> : <em>{creditedOr(l, (n) => `double, +${n} paillettes`, "double")}</em>}
      </p>
    </li>
  );
}

/* ---------- My profile ---------- */

function Profil({ me, lines, skin, onSkin }: { me: Profile; lines: Line[] | null; skin: SkinId; onSkin: (s: SkinId) => void }) {
  const [shown, setShown] = useState(20);
  const s = me.stats;
  const limit = me.weeklySpendLimitCents;
  const mood = s.bestRarity ? <>au top grâce à ma <b style={{ color: s.bestRarity.color }}>{s.bestRarity.label}</b></> : <>j&apos;attends ma 1re photo</>;
  return (
    <div className="skb-cols">
      <main className="skb-main">
        <Box title="Mon profil" className="skb-profile">
          <div className="skb-profile-id">
            <Avatar name={me.username} skin={skin} size="l" />
            <div>
              <h1 className="skb-glitter skb-profile-name">@{me.username}</h1>
              <p>Inscrit(e) le {new Date(me.memberSince).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}</p>
              <p>Humeur : {mood}</p>
            </div>
          </div>
          <h2 className="skb-kiffe-title">Kiffe :</h2>
          <ul className="skb-kiffe-list">
            <li><b>{s.openings}</b> coms postés</li>
            <li><b>{s.distinctPhotos}</b>/{s.totalPhotos} photos différentes</li>
            <li><b>{s.completedSeries}</b> album{s.completedSeries > 1 ? "s" : ""} complet{s.completedSeries > 1 ? "s" : ""}</li>
            <li><b>{s.shards}</b> paillettes</li>
            <li><b>{eur(s.totalSpentCents)}</b> dépensés en tout</li>
          </ul>
        </Box>

        <Box title="Mes derniers coms">
          {lines === null ? <p className="skb-wait">chargement...</p> : lines.length === 0 ? <p className="skb-muted">Aucun com posté pour l&apos;instant.</p> : (
            <>
              <ol className="skb-coms">{lines.slice(0, shown).map((l) => <Com key={l.id} l={l} username={me.username} withCase />)}</ol>
              {shown < lines.length && <button className="skb-btn skb-more" onClick={() => setShown(shown + 20)}>Coms plus anciens &gt;&gt;</button>}
            </>
          )}
        </Box>
      </main>

      <aside className="skb-side">
        <Box title="Ma pause">
          <p>Cette semaine : <b>{eur(me.weeklySpentCents)}</b>{limit != null ? <> sur <b>{eur(limit)}</b></> : ", sans plafond"}</p>
          {limit != null && <div className="skb-progress" aria-hidden="true"><i style={{ width: `${Math.min(100, (me.weeklySpentCents / Math.max(1, limit)) * 100)}%` }} /></div>}
          {me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date() && <p className="skb-warn">En pause jusqu&apos;au {new Date(me.selfExcludedUntil).toLocaleDateString("fr-FR")}.</p>}
          <ul className="skb-links">
            <li><Link href="/">Régler mon plafond, faire une pause</Link></li>
            <li><Link href="/legal/jeu-responsable">Jeu responsable</Link></li>
          </ul>
        </Box>
        <Box title="Personnaliser mon blog">
          <fieldset className="skb-skins">
            <legend>Mon skin :</legend>
            {SKINS.map((k) => (
              <label key={k.id} className={`skb-sk-${k.id}`}>
                <input type="radio" name="skb-skin" checked={skin === k.id} onChange={() => onSkin(k.id)} />
                <span className="skb-skin-swatch" aria-hidden="true" />
                {k.name}
              </label>
            ))}
          </fieldset>
        </Box>
      </aside>
    </div>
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="skb-veil" role="dialog" aria-modal="true" aria-labelledby="skb-waiver-title">
      <div className="skb-window skb-waiver">
        <header className="skb-window-bar"><span id="skb-waiver-title">Message important !!!</span><button onClick={onCancel} aria-label="Annuler">x</button></header>
        <div className="skb-comment-body">
          <p><b>Avant ton 1er com payant :</b> la photo t&apos;est livrée tout de suite. Pour la recevoir sans attendre, la loi te demande de renoncer au délai de rétractation de 14 jours.</p>
          <label className="skb-check">
            <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
            <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
          </label>
          <div className="skb-comment-actions">
            <button className="skb-btn skb-btn-big" disabled={!ticked || busy} onClick={ok}>Continuer</button>
            <button className="skb-link" onClick={onCancel}>Annuler</button>
          </div>
        </div>
      </div>
    </div>
  );
}
