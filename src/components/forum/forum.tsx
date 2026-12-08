"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type CreatorPublic, type CreatorSummary, type HistoryItem, type MarketCase, type MyCollection, type Profile, type RecoCase, type RecoReason } from "../types";
import { eur, frameNo } from "../lab/shared";
import { ago, clean, hrefOf, NO_LIST, parseRoute, REASON, TABS, toggle, UTABS, useStored, variant, type FRoute, type Tab } from "./shared";
import { CollectionThread, Flair, Thread, Vote } from "./thread";
import { creditedOr } from "@/lib/draw/duplicates";

type Line = HistoryItem & { caseName: string };

/** Le Forum: OnlyCase as an old-school link aggregator. Drops are posts, a creator is a community, photos are comments. */
export function Forum() {
  const [route, setRoute] = useState<FRoute>({ v: "front", tab: "hot" });
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [reco, setReco] = useState<RecoCase[]>([]);
  const [cols, setCols] = useState<MyCollection[]>([]);
  const [creators, setCreators] = useState<CreatorSummary[]>([]);
  const [q, setQ] = useState("");
  const [waiver, setWaiver] = useState<((ok: boolean) => void) | null>(null);
  /** Bumped after each draw so the karma, the progress and the "à finir" tab follow. */
  const [version, setVersion] = useState(0);
  const [flash, setFlash] = useState<number | null>(null);

  useEffect(() => {
    const sync = () => setRoute(parseRoute(location.hash));
    queueMicrotask(sync);
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
    document.querySelectorAll(".kb-sel").forEach((el) => el.classList.remove("kb-sel"));
  }, [route]);

  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);
  const signedIn = typeof me === "object" && me !== null;
  useEffect(() => {
    if (!signedIn) return;
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => {});
    api<{ creators: CreatorSummary[] }>("/api/creators").then((r) => setCreators(r.creators)).catch(() => {});
  }, [signedIn]);
  useEffect(() => {
    if (signedIn) api<{ collections: MyCollection[] }>("/api/me/collections").then((r) => setCols(r.collections)).catch(() => {});
  }, [signedIn, version]);

  useKeyboard();

  if (me === null) return <div className="f" aria-busy="true" />;
  if (me === "out") return <div className="f"><Door onIn={loadMe} /></div>;

  const ensureWaiver = () => (me.withdrawalWaived ? Promise.resolve(true) : new Promise<boolean>((res) => setWaiver(() => res)));
  const drawn = () => {
    const before = me.stats.shards;
    setVersion((v) => v + 1);
    void fetch("/api/me").then((r) => r.json()).then((m: Profile) => {
      setMe(m);
      if (m.stats.shards !== before) { setFlash(m.stats.shards - before); setTimeout(() => setFlash(null), 1600); }
    }).catch(() => {});
  };
  const logout = async () => { await fetch("/api/auth/logout", { method: "POST" }).catch(() => {}); setMe("out"); };

  const sub = route.v === "sub" ? route.handle : null;
  const tabs = route.v === "user"
    ? UTABS.map((t) => ({ label: t.label, href: hrefOf({ v: "user", tab: t.id }), on: route.tab === t.id }))
    : route.v === "post" ? [{ label: "commentaires", href: location.hash, on: true }]
    : route.v === "coll" ? [{ label: "collection", href: location.hash, on: true }]
    : TABS.map((t) => ({ label: t.label, href: sub ? hrefOf({ v: "sub", handle: sub, tab: t.id }) : hrefOf({ v: "front", tab: t.id }), on: "tab" in route && route.tab === t.id }));

  return (
    <div className="f">
      <SrBar creators={creators} cases={cases} />
      <header className="f-head">
        <a className="f-logo" href={hrefOf({ v: "front", tab: "hot" })} aria-label="onlycase, accueil">
          <span className="f-mark" aria-hidden="true"><i /><i /><i /><i /></span><span>only<b>case</b></span>
        </a>
        {sub && <a className="f-pagename" href={hrefOf({ v: "sub", handle: sub, tab: "hot" })}>o/{sub}</a>}
        {route.v === "user" && <span className="f-pagename">{me.username}</span>}
        <ul className="f-tabs">
          {tabs.map((t) => <li key={t.label}><a href={t.href} className={t.on ? "on" : ""}>{t.label}</a></li>)}
        </ul>
        <p className="f-user">
          <a href={hrefOf({ v: "user", tab: "apercu" })}>{me.username}</a>{" "}
          (<b title="karma d'éclats">{me.stats.shards}</b>{flash != null && flash !== 0 && <span className="karma-flash">{flash > 0 ? `+${flash}` : flash}</span>}
          {" · "}<span title="séries complètes">{me.stats.completedSeries}</span>)
          <span className="sep">|</span><Link href="/">messages</Link>
          <span className="sep">|</span><Link href="/">préférences</Link>
          <span className="sep">|</span><button onClick={logout}>déconnexion</button>
        </p>
      </header>

      <div className="f-body">
        <main className="f-main">
          {(route.v === "front" || route.v === "sub") && (
            <Listing cases={cases} reco={reco} cols={cols} tab={route.tab} handle={sub} q={q} />
          )}
          {route.v === "post" && <Thread key={route.slug} slug={route.slug} me={me} ensureWaiver={ensureWaiver} onDrawn={drawn} />}
          {route.v === "coll" && (
            <CollectionThread key={route.slug} slug={route.slug} me={me} onDrawn={drawn} creator={cols.find((c) => c.slug === route.slug)?.creator.handle ?? "op"} />
          )}
          {route.v === "user" && <UserPage me={me} tab={route.tab} cols={cols} cases={cases} />}
        </main>
        <aside className="f-side">
          {route.v === "user" ? <UserSide me={me} cols={cols} /> : (
            <>
              <form className="f-search" role="search" onSubmit={(e) => { e.preventDefault(); if (route.v !== "front" && route.v !== "sub") location.hash = hrefOf({ v: "front", tab: "hot" }); }}>
                <input type="search" placeholder="chercher" value={q} onChange={(e) => setQ(e.target.value)} aria-label="chercher une case" />
              </form>
              <button className="f-bigbtn" disabled={!cases?.length} onClick={() => { if (cases?.length) location.hash = hrefOf({ v: "post", slug: cases[Math.floor(Math.random() * cases.length)].slug }); }}>
                tirer une case au hasard
              </button>
              <a className="f-bigbtn" href={hrefOf({ v: "user", tab: "collections" })}>mes collections</a>
              {sub ? <SubBox handle={sub} cases={cases} /> : <FrontBox me={me} />}
              <Keys />
            </>
          )}
        </aside>
      </div>

      <footer className="f-foot">
        <div>
          <h3>à propos</h3>
          <Link href="/legal/cgv">cgv</Link>
          <Link href="/legal/jeu-responsable">jeu responsable</Link>
          <Link href="/">revenir à l&apos;app actuelle</Link>
        </div>
        <div>
          <h3>aide</h3>
          <Link href="/legal/jeu-responsable">probabilités</Link>
          <Link href="/">plafond de dépenses</Link>
          <Link href="/">faire une pause</Link>
        </div>
        <p className="f-legal">18+. Tirages aléatoires de photos, sans valeur monétaire. L&apos;utilisation de ce site vaut acceptation des CGV. © 2026 onlycase.</p>
      </footer>

      {waiver && (
        <Waiver
          onCancel={() => { waiver(false); setWaiver(null); }}
          onOk={() => { setMe({ ...me, withdrawalWaived: true }); waiver(true); setWaiver(null); }}
        />
      )}
    </div>
  );
}

/* ---------- Top strip: the viewer's communities ---------- */

function SrBar({ creators, cases }: { creators: CreatorSummary[]; cases: MarketCase[] | null }) {
  const [subs] = useStored("oc-forum-subs", NO_LIST);
  const [open, setOpen] = useState(false);
  const mine = creators.filter((c) => subs.includes(c.handle));
  const rest = creators.filter((c) => !subs.includes(c.handle));
  const random = () => { if (cases?.length) location.hash = hrefOf({ v: "post", slug: cases[Math.floor(Math.random() * cases.length)].slug }); };
  return (
    <nav className="f-srbar" aria-label="Communautés">
      <div className="f-drop">
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open}>mes communautés ▾</button>
        {open && (
          <ul onClick={() => setOpen(false)}>
            {mine.length ? mine.map((c) => <li key={c.handle}><a href={hrefOf({ v: "sub", handle: c.handle, tab: "hot" })}>o/{c.handle}</a></li>) : <li className="none">aucun abonnement</li>}
          </ul>
        )}
      </div>
      <a href={hrefOf({ v: "front", tab: "hot" })}>populaire</a><span>-</span>
      <a href={hrefOf({ v: "front", tab: "top" })}>tout</a><span>-</span>
      <button onClick={random}>aléatoire</button>
      <span className="pipe">|</span>
      {[...mine, ...rest].map((c, i) => (
        <span key={c.handle}>{i > 0 && <span>-</span>}<a className={subs.includes(c.handle) ? "sub" : ""} href={hrefOf({ v: "sub", handle: c.handle, tab: "hot" })}>{c.handle}</a></span>
      ))}
    </nav>
  );
}

/* ---------- Listing ---------- */

function Listing({ cases, reco, cols, tab, handle, q }: { cases: MarketCase[] | null; reco: RecoCase[]; cols: MyCollection[]; tab: Tab; handle: string | null; q: string }) {
  const [hidden, setHidden] = useStored("oc-forum-hidden", NO_LIST);
  const reasons = useMemo(() => new Map(reco.map((r, i) => [r.slug, { r: r.reason, i }])), [reco]);
  const progress = useMemo(() => new Map(cols.map((c) => [c.slug, c.owned / Math.max(1, c.total)])), [cols]);
  const [undo, setUndo] = useState<string | null>(null);

  if (!cases) return <p className="f-empty">chargement…</p>;
  const needle = q.trim().toLowerCase();
  let list = cases.filter((c) => (!handle || c.creator.handle === handle) && !hidden.includes(c.slug)
    && (!needle || `${c.name} ${c.series.title} ${c.creator.handle}`.toLowerCase().includes(needle)));
  const rank = (c: MarketCase) => reasons.get(c.slug)?.i ?? 1e6;
  if (tab === "hot") list = [...list].sort((a, b) => rank(a) - rank(b));
  if (tab === "finish") list = list.filter((c) => (progress.get(c.series.slug) ?? 0) > 0).sort((a, b) => (progress.get(b.series.slug) ?? 0) - (progress.get(a.series.slug) ?? 0));
  if (tab === "top") list = [...list].sort((a, b) => b.series.photoCount - a.series.photoCount);
  if (tab === "cheap") list = [...list].sort((a, b) => a.priceCents - b.priceCents);

  return (
    <>
      {undo && (
        <p className="f-undo">post masqué. <button onClick={() => { setHidden(hidden.filter((h) => h !== undo)); setUndo(null); }}>annuler</button></p>
      )}
      {list.length === 0 && <p className="f-empty">{tab === "finish" ? "rien à finir. tire une première case pour commencer une série." : "il n'y a rien ici."}</p>}
      <ol className="f-listing">
        {list.map((c, i) => (
          <Post
            key={c.slug} c={c} n={i + 1} reason={reasons.get(c.slug)?.r} owned={progress.get(c.series.slug)}
            onHide={() => { setHidden([...hidden, c.slug]); setUndo(c.slug); }}
          />
        ))}
      </ol>
    </>
  );
}

function Post({ c, n, reason, owned, onHide }: { c: MarketCase; n: number; reason?: RecoReason; owned?: number; onHide: () => void }) {
  const [saved, setSaved] = useStored("oc-forum-saved", NO_LIST);
  const [shared, setShared] = useState(false);
  const top = c.tiers[c.tiers.length - 1];
  const href = hrefOf({ v: "post", slug: c.slug });
  const sub = hrefOf({ v: "sub", handle: c.creator.handle, tab: "hot" });
  const share = () => {
    void navigator.clipboard?.writeText(`${location.origin}${location.pathname}${href}`).catch(() => {});
    setShared(true); setTimeout(() => setShared(false), 1400);
  };
  return (
    <li className="f-thing" data-nav>
      <span className="rank">{n}</span>
      <Vote id={c.slug} />
      <a className="thumb" href={href} tabIndex={-1} aria-hidden="true">
        {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" loading="lazy" draggable={false} /> : <span className="thumb-self" />}
      </a>
      <div className="entry">
        <p className="title">
          <span className="linkflair">{variant(c.name)}</span>{" "}
          <a className="title-link" href={href} data-open>{c.series.title}</a>{" "}
          {top && <Flair t={top}>{top.count} {top.label}</Flair>}{" "}
          <span className="domain">({eur(c.priceCents)} la case)</span>
        </p>
        <p className="tagline">
          soumis par <a className="author" href={sub}>{c.creator.handle}</a> dans <a href={sub}>o/{c.creator.handle}</a>
          {reason && <span className={`reason ${reason.kind}`}> · {REASON[reason.kind](reason)}</span>}
          {owned != null && owned >= 1 && <span className="reason continue"> · complète</span>}
        </p>
        <ul className="buttons">
          <li><a className="comments" href={href}>{c.series.photoCount} commentaires</a></li>
          <li><button onClick={share}>{shared ? "lien copié" : "partager"}</button></li>
          <li><button onClick={() => setSaved(toggle(saved, c.slug))}>{saved.includes(c.slug) ? "ne plus sauvegarder" : "sauvegarder"}</button></li>
          <li><button onClick={onHide}>masquer</button></li>
        </ul>
      </div>
    </li>
  );
}

/* ---------- Sidebar ---------- */

function FrontBox({ me }: { me: Profile }) {
  const limit = me.weeklySpendLimitCents;
  return (
    <section className="f-box">
      <h2>o/onlycase</h2>
      <p>Des photos de créateurs, tirées au hasard. Chaque case est un post, chaque photo un commentaire.</p>
      <h3>règles</h3>
      <ol className="rules">
        <li>Réservé aux 18 ans et plus.</li>
        <li>Tirage aléatoire, sans valeur monétaire, sans revente.</li>
        <li>Taux et garanties publiés sur chaque post.</li>
        <li>Un plafond hebdomadaire et une pause sont à ta disposition.</li>
      </ol>
      <p className="spend">cette semaine : <b>{eur(me.weeklySpentCents)}</b>{limit != null ? ` sur ${eur(limit)}` : ", sans plafond"} · <Link href="/">régler</Link></p>
      <p className="small"><Link href="/legal/jeu-responsable">jeu responsable</Link> · <Link href="/legal/cgv">cgv</Link></p>
    </section>
  );
}

function SubBox({ handle, cases }: { handle: string; cases: MarketCase[] | null }) {
  const [subs, setSubs] = useStored("oc-forum-subs", NO_LIST);
  const [c, setC] = useState<CreatorPublic | null>(null);
  useEffect(() => { api<CreatorPublic>(`/api/creators/${handle}`).then(setC).catch(() => setC(null)); }, [handle]);
  const on = subs.includes(handle);
  const drops = cases?.filter((x) => x.creator.handle === handle) ?? [];
  const series = new Set(drops.map((x) => x.series.slug)).size;
  return (
    <section className="f-box">
      <h2>o/{handle}</h2>
      <button className={`f-subscribe${on ? " on" : ""}`} onClick={() => setSubs(toggle(subs, handle))}>{on ? "se désabonner" : "s'abonner"}</button>
      <p className="counts"><b>{series}</b> {series > 1 ? "séries" : "série"} · <b>{drops.length}</b> {drops.length > 1 ? "cases" : "case"}</p>
      {c && <p className="sub-name">{clean(c.displayName)}{c.verified && <span className="verified" title="créateur vérifié">vérifié</span>}</p>}
      {c?.bio && <p className="bio">{c.bio}</p>}
      <h3>modérateurs</h3>
      <p><a className="author" href={hrefOf({ v: "sub", handle, tab: "hot" })}>u/{handle}</a></p>
      <h3>règles</h3>
      <ol className="rules">
        <li>Taux publiés sur chaque post.</li>
        <li>Tirage aléatoire, sans valeur monétaire.</li>
        <li>18+.</li>
      </ol>
    </section>
  );
}

function Keys() {
  return (
    <section className="f-box keys" aria-label="Raccourcis clavier">
      <h3>clavier</h3>
      <dl>
        <div><dt><kbd>j</kbd> <kbd>k</kbd></dt><dd>suivant, précédent</dd></div>
        <div><dt><kbd>a</kbd> <kbd>z</kbd></dt><dd>pour, contre</dd></div>
        <div><dt><kbd>o</kbd></dt><dd>ouvrir</dd></div>
        <div><dt><kbd>x</kbd></dt><dd>replier</dd></div>
      </dl>
    </section>
  );
}

/** RES-style keyboard navigation over everything marked data-nav in the main column. */
function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select")) return;
      const items = [...document.querySelectorAll<HTMLElement>(".f-main [data-nav]")].filter((el) => el.offsetParent !== null);
      const cur = items.findIndex((el) => el.classList.contains("kb-sel"));
      const el = items[cur];
      const own = (sel: string) => el?.querySelector<HTMLElement>(`:scope > ${sel}`);
      if (e.key === "j" || e.key === "k") {
        const next = Math.max(0, Math.min(items.length - 1, cur + (e.key === "j" ? 1 : -1)));
        el?.classList.remove("kb-sel");
        items[next]?.classList.add("kb-sel");
        items[next]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } else if (e.key === "a") own(".vote [data-up]")?.click();
      else if (e.key === "z") own(".vote [data-down]")?.click();
      else if (e.key === "x") own(".cmt-entry > .tagline [data-collapse]")?.click();
      else if (e.key === "o" || e.key === "Enter") {
        const target = own(".entry [data-open]") ?? own(".cmt-entry [data-open]");
        if (!target) return;
        e.preventDefault(); target.click();
      } else return;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/* ---------- The viewer's page ---------- */

const day = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric" });

function UserPage({ me, tab, cols, cases }: { me: Profile; tab: string; cols: MyCollection[]; cases: MarketCase[] | null }) {
  const [rows, setRows] = useState<Line[] | null>(null);
  const [saved] = useStored("oc-forum-saved", NO_LIST);
  useEffect(() => { if (tab === "apercu") api<{ openings: Line[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, [tab]);

  if (tab === "collections") {
    if (!cols.length) return <p className="f-empty">aucune collection. chaque photo tirée vient se ranger ici.</p>;
    return (
      <ol className="f-listing">
        {cols.map((c, i) => (
          <li key={c.slug} className="f-thing" data-nav>
            <span className="rank">{i + 1}</span>
            <Vote id={`col-${c.slug}`} />
            <a className="thumb" href={hrefOf({ v: "coll", slug: c.slug })} tabIndex={-1} aria-hidden="true">{c.coverUrl && <img src={c.coverUrl} alt="" loading="lazy" draggable={false} />}</a>
            <div className="entry">
              <p className="title">
                {c.owned >= c.total && <span className="linkflair done">complète</span>}{" "}
                <a className="title-link" href={hrefOf({ v: "coll", slug: c.slug })} data-open>{c.title}</a> <span className="domain">({c.owned}/{c.total})</span>
              </p>
              <p className="tagline">de <a className="author" href={hrefOf({ v: "sub", handle: c.creator.handle, tab: "hot" })}>{c.creator.handle}</a> dans <a href={hrefOf({ v: "sub", handle: c.creator.handle, tab: "hot" })}>o/{c.creator.handle}</a></p>
              <div className="progress"><i style={{ width: `${(c.owned / Math.max(1, c.total)) * 100}%` }} /></div>
            </div>
          </li>
        ))}
      </ol>
    );
  }
  if (tab === "sauvegardes") {
    const list = (cases ?? []).filter((c) => saved.includes(c.slug));
    if (!list.length) return <p className="f-empty">rien de sauvegardé.</p>;
    return <ol className="f-listing">{list.map((c, i) => <Post key={c.slug} c={c} n={i + 1} onHide={() => {}} />)}</ol>;
  }
  if (!rows) return <p className="f-empty">chargement…</p>;
  if (!rows.length) return <p className="f-empty">{me.username} n&apos;a encore rien tiré.</p>;
  return (
    <ol className="f-overview">
      {rows.map((r) => (
        <li key={r.id} className="f-ov" data-nav>
          <p className="ov-link"><b>#{frameNo(r.photo.number)} {r.photo.title}</b> <span>dans {r.caseName}</span></p>
          <p className="tagline">
            <a className="author you" href={hrefOf({ v: "user", tab: "apercu" })}>{me.username}</a> <Flair t={r.rarity}>{r.rarity.label}</Flair>{" "}
            <span className="score">{r.isNew ? "nouvelle" : creditedOr(r, (n) => `doublon, +${n} éclats`, "doublon")}</span> <time dateTime={r.at}>{ago(r.at)}</time>
            {r.bundle > 1 && <span className="tag-bonus">×{r.bundle}</span>}
            <span className="nonce">tirage #{r.nonce}</span>
          </p>
        </li>
      ))}
    </ol>
  );
}

function UserSide({ me, cols }: { me: Profile; cols: MyCollection[] }) {
  const s = me.stats;
  const done = cols.filter((c) => c.owned >= c.total);
  const limit = me.weeklySpendLimitCents;
  return (
    <>
      <section className="f-box user-box">
        <h2>{me.username}</h2>
        <p className="karma"><b>{s.shards}</b> karma d&apos;éclats</p>
        <p className="karma"><b>{s.openings}</b> karma de tirages</p>
        <p className="small">membre depuis le {day.format(new Date(me.memberSince))}</p>
        <p className="small">{s.distinctPhotos} photos différentes sur {s.totalPhotos} · {eur(s.totalSpentCents)} dépensés</p>
        <p className="spend">cette semaine : <b>{eur(me.weeklySpentCents)}</b>{limit != null ? ` sur ${eur(limit)}` : ", sans plafond"} · <Link href="/">régler, faire une pause</Link></p>
      </section>
      <section className="f-box trophies">
        <h3>vitrine à trophées</h3>
        <ul>
          {done.map((c) => <li key={c.slug}><Trophy tone="gold" /><span><b>Série complète</b><small>{c.title}</small></span></li>)}
          {s.bestRarity && <li><Trophy tone="tier" color={s.bestRarity.color} /><span><b>Meilleur tirage</b><small>{s.bestRarity.label}</small></span></li>}
          {s.openings >= 10 && <li><Trophy tone="silver" /><span><b>Dix tirages</b><small>{s.openings} au total</small></span></li>}
          <li><Trophy tone="bronze" /><span><b>Membre</b><small>depuis {new Date(me.memberSince).getFullYear()}</small></span></li>
        </ul>
      </section>
    </>
  );
}

function Trophy({ tone, color }: { tone: "gold" | "silver" | "bronze" | "tier"; color?: string }) {
  return (
    <svg className={`trophy ${tone}`} viewBox="0 0 24 24" aria-hidden="true" style={color ? { color } : undefined}>
      <path d="M6 3h12v3h3v2a5 5 0 0 1-5 5h-.3A5 5 0 0 1 13 15.8V18h3v3H8v-3h3v-2.2A5 5 0 0 1 8.3 13H8a5 5 0 0 1-5-5V6h3Zm0 5V8H5a3 3 0 0 0 1 2.2Zm12 0v2.2A3 3 0 0 0 19 8Z" />
    </svg>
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
    <div className="f-door">
      <header className="f-head"><span className="f-logo"><span className="f-mark" aria-hidden="true"><i /><i /><i /><i /></span><span>only<b>case</b></span></span></header>
      <p className="f-door-msg">il faut être connecté pour faire ça.</p>
      <div className="f-door-cols">
        <section className="f-box">
          <h2>créer un compte</h2>
          <p>un compte de test local, ouvert tout de suite.</p>
          <button className="f-btn" disabled={busy} onClick={enter}>{busy ? "création…" : "entrer"}</button>
        </section>
        <section className="f-box">
          <h2>se connecter</h2>
          <p>avec ton compte habituel.</p>
          <Link className="f-btn" href="/">se connecter</Link>
        </section>
      </div>
      <p className="f-legal">18+ · <Link href="/legal/cgv">cgv</Link> · <Link href="/legal/jeu-responsable">jeu responsable</Link></p>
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
  return (
    <div className="f-modal-wrap" role="dialog" aria-modal="true" aria-labelledby="f-waiver">
      <div className="f-modal">
        <h2 id="f-waiver">avant ton premier tirage</h2>
        <p>La photo t&apos;est livrée dès le tirage. Pour la recevoir tout de suite, la loi te demande de renoncer au délai de rétractation de 14 jours.</p>
        <label>
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />{" "}
          je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">cgv</Link>).
        </label>
        <div className="f-modal-actions">
          <button className="f-btn" disabled={!ticked || busy} onClick={ok}>continuer</button>
          <button className="f-link" onClick={onCancel}>annuler</button>
        </div>
      </div>
    </div>
  );
}
