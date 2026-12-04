"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { api, PITY_DISABLED, randomClientSeed, tierOf, type CaseData, type Collection, type CraftCase, type Opening, type OpenResult, type Photo, type Profile, type TierRef } from "../types";
import { eur, frameNo, Media, pct } from "../lab/shared";
import { hrefOf, NO_VOTES, useStored, variant } from "./shared";
import { creditedOr } from "@/lib/draw/duplicates";

/* ---------- Small pieces shared by listings and threads ---------- */

/** Up and down arrows. Scores stay hidden ("•"), the way fresh posts show them: only the viewer's own vote is kept. */
export function Vote({ id, small = false }: { id: string; small?: boolean }) {
  const [votes, setVotes] = useStored("oc-forum-votes", NO_VOTES);
  const v = votes[id] ?? 0;
  const cast = (n: 1 | -1) => {
    const next = { ...votes };
    if (v === n) delete next[id]; else next[id] = n;
    setVotes(next);
  };
  return (
    <div className={`vote${small ? " small" : ""}`} data-v={v}>
      <button data-up aria-label="voter pour" aria-pressed={v === 1} onClick={() => cast(1)}><Arrow /></button>
      <span className="score" title="score masqué">•</span>
      <button data-down aria-label="voter contre" aria-pressed={v === -1} onClick={() => cast(-1)}><Arrow down /></button>
    </div>
  );
}

function Arrow({ down = false }: { down?: boolean }) {
  return (
    <svg viewBox="0 0 15 14" aria-hidden="true" className={down ? "down" : "up"}>
      <path d="M7.5 0 15 7.5H10.5V14H4.5V7.5H0Z" />
    </svg>
  );
}

export function Flair({ t, children }: { t: { color: string }; children: ReactNode }) {
  return <span className="flair" style={{ "--fc": t.color } as CSSProperties}>{children}</span>;
}

/** Awards a draw earns from its rarity level (0 to 4): none, bronze, silver, gold, then platinum on top of gold. */
const AWARDS: { name: string; tone: string }[][] = [
  [],
  [{ name: "Bronze", tone: "bronze" }],
  [{ name: "Argent", tone: "silver" }],
  [{ name: "Or", tone: "gold" }],
  [{ name: "Platine", tone: "plat" }, { name: "Or", tone: "gold" }, { name: "Argent", tone: "silver" }],
];

function Awards({ level }: { level: number }) {
  const list = AWARDS[Math.max(0, Math.min(4, level))];
  if (!list.length) return null;
  return (
    <span className="awards">
      {list.map((a, i) => (
        <span key={i} className={`award ${a.tone}`} title={a.name} style={{ "--i": i } as CSSProperties}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="7.2" />
            <path d="M8 3.2 9.3 6.4 12.6 6.6 10.1 8.8 10.9 12.1 8 10.3 5.1 12.1 5.9 8.8 3.4 6.6 6.7 6.4Z" />
          </svg>
        </span>
      ))}
      <span className="award-n">{list.length > 1 ? `×${list.length}` : list[0].name.toLowerCase()}</span>
    </span>
  );
}

/** One comment: arrows, the [–] toggle, a tagline, a body, its replies. */
function Cmt({ id, head, children, kids, kidCount = 0, className = "", style, depth = 0, actions }: {
  id: string; head: ReactNode; children?: ReactNode; kids?: ReactNode; kidCount?: number; className?: string; style?: CSSProperties; depth?: number; actions?: ReactNode;
}) {
  const [shut, setShut] = useState(false);
  return (
    <div className={`cmt depth-${depth % 2}${shut ? " shut" : ""} ${className}`} style={style} data-nav>
      {!shut && <Vote id={id} small />}
      <div className="cmt-entry">
        <p className="tagline">
          <button className="collapse" data-collapse onClick={() => setShut((s) => !s)} aria-expanded={!shut}>[{shut ? "+" : "–"}]</button>{" "}
          {head}
          {shut && kidCount > 0 && <span className="kids"> ({kidCount} {kidCount > 1 ? "enfants" : "enfant"})</span>}
        </p>
        {!shut && (
          <>
            {children && <div className="md">{children}</div>}
            {actions && <ul className="buttons">{actions}</ul>}
            {kids && <div className="child">{kids}</div>}
          </>
        )}
      </div>
    </div>
  );
}

/* ---------- The photos of a series, as a comment tree ---------- */

export type Sort = "best" | "number" | "owned";
const SORTS: { id: Sort; label: string }[] = [{ id: "best", label: "meilleurs" }, { id: "number", label: "numéro" }, { id: "owned", label: "possédées d'abord" }];

export function SortMenu({ sort, onSort, count }: { sort: Sort; onSort: (s: Sort) => void; count: number }) {
  return (
    <div className="menuarea">
      <span className="all">tous les {count} commentaires</span>
      <label>trier par :{" "}
        <select value={sort} onChange={(e) => onSort(e.target.value as Sort)}>
          {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </label>
    </div>
  );
}

/** "best" nests the photos under one sticky comment per rarity, rarest first; the other orders are flat. */
export function Tree({ photos, tiers, creator, sort, previews = [], rates }: {
  photos: Photo[]; tiers: TierRef[]; creator: string; sort: Sort; previews?: CaseData["previews"]; rates?: Record<string, number>;
}) {
  const teaser = new Map(previews.map((p) => [p.id, p.previewUrl]));
  const one = (p: Photo, depth: number) => <PhotoCmt key={p.id} p={p} t={tierOf(tiers, p.rarity)} creator={creator} depth={depth} teaser={teaser.get(p.id)} />;
  const byNo = [...photos].sort((a, b) => a.number - b.number || Number(a.isBonus) - Number(b.isBonus));
  if (sort === "number") return <>{byNo.map((p) => one(p, 0))}</>;
  if (sort === "owned") return <>{[...byNo].sort((a, b) => Number(b.quantity > 0) - Number(a.quantity > 0)).map((p) => one(p, 0))}</>;
  return (
    <>
      {[...tiers].reverse().map((t) => {
        const mine = byNo.filter((p) => p.rarity === t.key);
        if (!mine.length) return null;
        const owned = mine.filter((p) => p.quantity > 0).length;
        return (
          <Cmt
            key={t.key} id={`tier-${t.key}`} className="sticky" kidCount={mine.length}
            head={<><a className="author mod" href={hrefOf({ v: "sub", handle: creator, tab: "hot" })}>{creator}</a><span className="tag-m" title="modérateur">M</span> <Flair t={t}>{t.label}</Flair> <span className="stickied">épinglé</span></>}
            kids={mine.map((p) => one(p, 1))}
          >
            <p><b>{t.label}</b> : {mine.length} {mine.length > 1 ? "photos" : "photo"}{rates?.[t.key] != null ? `, ${pct(rates[t.key])} des tirages` : ""}. Tu en as {owned}.</p>
          </Cmt>
        );
      })}
    </>
  );
}

function PhotoCmt({ p, t, creator, depth, teaser }: { p: Photo; t: TierRef; creator: string; depth: number; teaser?: string }) {
  const [big, setBig] = useState(false);
  const owned = p.quantity > 0;
  const src = owned && !p.removed ? p.thumbUrl ?? p.imageUrl : null;
  const label = `#${frameNo(p.number)}${p.isBonus ? "B" : ""}`;
  if (!owned) {
    return (
      <Cmt id={`ph-${p.id}`} className="deleted" depth={depth} head={<><span className="author gone">[supprimé]</span> <span className="score">{label}</span></>}>
        <p className="gone">[supprimé]</p>
        {teaser && <img className="teaser" src={teaser} alt="" draggable={false} />}
      </Cmt>
    );
  }
  return (
    <Cmt
      id={`ph-${p.id}`} depth={depth} className={p.isBonus ? "bonus" : ""}
      head={<>
        <a className="author" href={hrefOf({ v: "sub", handle: creator, tab: "hot" })}>{creator}</a><span className="tag-s" title="auteur du post">S</span> <Flair t={t}>{t.label}</Flair>{" "}
        <span className="score">{p.quantity > 1 ? `${p.quantity} exemplaires` : "1 exemplaire"}</span>
        {p.isBonus && <span className="tag-bonus">bonus</span>}
      </>}
      actions={src && <li><button data-open onClick={() => setBig((b) => !b)}>{big ? "réduire" : "agrandir"}</button></li>}
    >
      <p>{label} <b>{p.title}</b></p>
      {p.removed ? <p className="gone">[retiré par la modération]</p> : src && (
        <button className={`inline-img${big ? " big" : ""}`} onClick={() => setBig((b) => !b)} aria-label={big ? "réduire" : `agrandir ${p.title}`}>
          <Media src={big && p.imageUrl ? p.imageUrl : src} kind={big ? p.kind : p.thumbUrl ? "image" : p.kind} alt={p.title} />
        </button>
      )}
    </Cmt>
  );
}

/* ---------- Drawing: a paid opening or a craft, posted as a new comment ---------- */

export type Drawn = { id: string; at: number; res: OpenResult; caseName: string; craft: boolean };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Posts a draw and keeps the session's ones, newest first. The submit takes at least 1.1 s, like a real form post. */
export function useDraw(onDrawn: () => void) {
  const [posts, setPosts] = useState<Drawn[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [fail, setFail] = useState<string | null>(null);

  const draw = async (key: string, url: string, caseName: string, quantity?: 1 | 10) => {
    setBusy(key); setFail(null);
    const idem = crypto.randomUUID();
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: quantity ? JSON.stringify({ quantity }) : undefined,
    });
    try {
      // After a seed rotation, the browser picks the client seed once the new hash is published.
      const drawn = call().catch(async (e: Error & { code?: string }) => {
        if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
        await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
        return call();
      });
      const [r] = await Promise.all([drawn, wait(1100)]);
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setPosts((p) => [{ id: idem, at: Date.now(), res: r, caseName, craft: !quantity }, ...p]);
      onDrawn();
    } catch (e) {
      setFail((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return { posts, busy, fail, draw };
}

/** The "submitting…" placeholder shown while the draw is posted. */
export function Pending({ me, n }: { me: Profile; n: number }) {
  return (
    <div className="cmt pending" aria-live="polite">
      <div className="cmt-entry">
        <p className="tagline"><span className="author you">{me.username}</span> <span className="score">envoi…</span></p>
        <div className="md"><p>soumission de {n > 1 ? `${n} tirages` : "ton tirage"}<span className="dots" aria-hidden="true" /></p></div>
      </div>
    </div>
  );
}

/** A draw of the session: one comment, or a parent with 10 replies (3 shown, the rest behind "load more comments"). */
export function DrawnPost({ post, me }: { post: Drawn; me: Profile }) {
  const ops = post.res.openings;
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [more, setMore] = useState(false);
  const reveal = (i: number) => setOpen((s) => new Set(s).add(i));
  const done = post.res.seriesCompleted && (
    <div className="sticky-note"><b>épinglé</b> Série complète. Tous les commentaires de ce fil sont à toi.</div>
  );
  if (ops.length === 1) {
    return <>{done}<OpeningCmt o={ops[0]} me={me} open={open.has(0)} onOpen={() => reveal(0)} craft={post.craft} fresh /></>;
  }
  const shown = more ? ops : ops.slice(0, 3);
  const best = Math.max(...ops.map((o) => o.tier.level));
  return (
    <>
      {done}
      <Cmt
        id={`drawn-${post.id}`} className="fresh" kidCount={ops.length}
        head={<><a className="author you" href={hrefOf({ v: "user", tab: "apercu" })}>{me.username}</a> <span className="score">×{ops.length}</span> <time>à l&apos;instant</time>{open.size === ops.length && <Awards level={best} />}</>}
        actions={<li><button onClick={() => { setMore(true); setOpen(new Set(ops.map((_, i) => i))); }}>tout révéler</button></li>}
        kids={
          <>
            {shown.map((o, i) => <OpeningCmt key={o.index} o={o} me={me} open={open.has(i)} onOpen={() => reveal(i)} depth={1} delay={more && i >= 3 ? (i - 3) * 90 : 0} />)}
            {!more && <button className="morecomments" onClick={() => setMore(true)}>charger plus de commentaires ({ops.length - 3} réponses)</button>}
          </>
        }
      >
        <p>{ops.length} tirages dans <b>{post.caseName}</b>. {ops.filter((o) => o.isNew).length} nouvelles{creditedOr({ shardsGained: ops.reduce((n, o) => n + o.shardsGained, 0) }, (n) => `, ${n} éclats de doublons`, "")}.</p>
      </Cmt>
    </>
  );
}

/** One drawn photo, under a spoiler until clicked; the awards drop in once it is revealed. */
function OpeningCmt({ o, me, open, onOpen, depth = 0, delay = 0, craft = false, fresh = false }: {
  o: Opening; me: Profile; open: boolean; onOpen: () => void; depth?: number; delay?: number; craft?: boolean; fresh?: boolean;
}) {
  const lvl = o.tier.level;
  return (
    <Cmt
      id={`op-${o.photo.id}-${o.index}`} depth={depth}
      className={`drawn lvl-${lvl}${fresh ? " fresh" : ""}${open ? " open" : ""}${open && lvl >= 3 ? " gilded" : ""}`}
      style={{ "--tc": o.tier.color, "--d": `${delay}ms` } as CSSProperties}
      head={<>
        <a className="author you" href={hrefOf({ v: "user", tab: "apercu" })}>{me.username}</a>{" "}
        {open ? <Flair t={o.tier}>{o.tier.label}</Flair> : <span className="flair unknown">?</span>}{" "}
        <span className="score">{open ? (o.isNew ? "nouvelle" : creditedOr(o, (n) => `doublon, +${n} éclats`, "doublon")) : "1 point"}</span>{" "}
        <time>à l&apos;instant</time>{craft && <span className="tag-bonus">éclats</span>}
        {open && <Awards level={lvl} />}
      </>}
    >
      <p>
        #{frameNo(o.photo.number)}{" "}
        {open ? <b>{o.photo.title}</b> : <button className="spoiler" data-open onClick={onOpen} aria-label="spoiler, révéler">{"█".repeat(Math.min(24, Math.max(6, o.photo.title.length)))}</button>}
      </p>
      <button className={`inline-img spoiled${open ? " shown" : ""}`} onClick={onOpen} disabled={open} aria-label={open ? o.photo.title : "révéler la photo"}>
        <Media src={o.photo.imageUrl} kind={o.photo.kind} alt={open ? o.photo.title : ""} />
        {!open && <span className="spoiler-tag">spoiler</span>}
      </button>
    </Cmt>
  );
}

/* ---------- Post page: one case ---------- */

export function Thread({ slug, me, ensureWaiver, onDrawn }: { slug: string; me: Profile; ensureWaiver: () => Promise<boolean>; onDrawn: () => void }) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("best");
  const [tick, setTick] = useState(0);
  const { posts, busy, fail, draw } = useDraw(() => { setTick((t) => t + 1); onDrawn(); });

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, tick]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);

  if (err) return <p className="f-empty">{err}</p>;
  if (!d) return <p className="f-empty">chargement…</p>;

  const handle = d.creator.handle;
  const blocked = !d.case.active ? "Ce fil est verrouillé : la case n'est plus en vente." : me.selfExcludedUntil ? `Pause en cours jusqu'au ${new Date(me.selfExcludedUntil).toLocaleDateString("fr-FR")}.` : null;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const open = async (q: 1 | 10) => { if (await ensureWaiver()) await draw(`q${q}`, `/api/cases/${d.case.slug}/open`, d.case.name, q); };
  const craft = (k: CraftCase) => draw(k.slug, `/api/cases/${k.slug}/craft`, k.name);
  const rates = Object.fromEntries(d.rarities.map((r) => [r.key, r.baseRate]));
  const pity = d.me && [
    { label: d.guaranteeTier.label, every: d.pity.rareEvery, left: d.me.rareGuaranteedIn },
    { label: d.topTier.label, every: d.pity.hard, left: d.me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED);

  return (
    <article className="f-thread">
      <div className="f-thing self" data-nav>
        <Vote id={d.case.slug} />
        {d.series.coverUrl && <span className="thumb"><img src={d.series.coverUrl} alt="" draggable={false} /></span>}
        <div className="entry">
          <p className="title">
            <span className="linkflair">{variant(d.case.name)}</span>{" "}
            <a className="title-link" href={hrefOf({ v: "post", slug: d.case.slug })}>{d.series.title}</a>{" "}
            <span className="domain">(o/{handle})</span>
          </p>
          <p className="tagline">soumis par <a className="author" href={hrefOf({ v: "sub", handle, tab: "hot" })}>{handle}</a><span className="tag-m">M</span> dans <a href={hrefOf({ v: "sub", handle, tab: "hot" })}>o/{handle}</a></p>
          <div className="usertext">
            {d.series.description && <p>{d.series.description}</p>}
            <p><b>{d.series.photoCount} photos</b>, tirage au hasard. La case : <b>{eur(d.case.priceCents)}</b>. Le paquet de 10 : <b>{eur(d.case.bundlePriceCents)}</b>{discount > 0 ? ` (−${discount} %)` : ""}.</p>
            <table>
              <thead><tr><th>Rareté</th><th>Photos</th><th>Taux</th><th>Avec garantie</th></tr></thead>
              <tbody>
                {d.rarities.map((r) => (
                  <tr key={r.key}><td><Flair t={r}>{r.label}</Flair></td><td>{r.photoCount}</td><td>{pct(r.baseRate)}</td><td>{pct(r.consolidatedRate)}</td></tr>
                ))}
              </tbody>
            </table>
            {pity && pity.length > 0 && (
              <blockquote>{pity.map((r) => <p key={r.label}><b>{r.label}</b> garanti dans {r.left} {r.left > 1 ? "tirages" : "tirage"}.</p>)}</blockquote>
            )}
          </div>
          <ul className="buttons">
            <li><span>{d.series.photoCount} commentaires</span></li>
            <li><Link href={`/legal/jeu-responsable`}>probabilités</Link></li>
            <li><Link href="/legal/cgv">cgv</Link></li>
          </ul>
        </div>
      </div>

      <div className="f-submit">
        <p className="as">tirer en tant que <a href={hrefOf({ v: "user", tab: "apercu" })}>{me.username}</a></p>
        {blocked ? <p className="locked">{blocked}</p> : (
          <div className="submit-row">
            <button className="f-btn" disabled={!!busy} onClick={() => open(1)}>{busy === "q1" ? "envoi…" : `tirer 1 · ${eur(d.case.priceCents)}`}</button>
            <button className="f-btn" disabled={!!busy} onClick={() => open(10)}>{busy === "q10" ? "envoi…" : `tirer 10 · ${eur(d.case.bundlePriceCents)}`}</button>
            {col?.craftCases.map((k) => (
              <button key={k.slug} className="f-btn ghost" disabled={!!busy || col.shardBalance < k.cost} onClick={() => craft(k)}>
                {busy === k.slug ? "envoi…" : `${variant(k.name).toLowerCase()} · ${k.cost} éclats`}
              </button>
            ))}
            {fail && <span className="f-error">{fail}</span>}
          </div>
        )}
        <p className="fine">
          En tirant, tu demandes la livraison immédiate et renonces au droit de rétractation (<Link href="/legal/cgv">CGV</Link>).
          Tirage aléatoire, sans valeur monétaire. 18+. Paiement simulé en local.
        </p>
      </div>

      <SortMenu sort={sort} onSort={setSort} count={d.series.photoCount + posts.reduce((n, p) => n + p.res.openings.length, 0)} />
      <div className="f-comments">
        {busy && <Pending me={me} n={busy === "q10" ? 10 : 1} />}
        {posts.map((p) => <DrawnPost key={p.id} post={p} me={me} />)}
        {col ? <Tree photos={col.photos} tiers={col.tiers} creator={handle} sort={sort} previews={d.previews} rates={rates} /> : <p className="f-empty">aucun commentaire</p>}
      </div>
    </article>
  );
}

/* ---------- A series of the viewer's collection ---------- */

export function CollectionThread({ slug, me, creator, onDrawn }: { slug: string; me: Profile; creator: string; onDrawn: () => void }) {
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("best");
  const [tick, setTick] = useState(0);
  const { posts, busy, fail, draw } = useDraw(() => { setTick((t) => t + 1); onDrawn(); });

  useEffect(() => { api<Collection>(`/api/series/${slug}/collection`).then(setCol).catch((e: Error) => setErr(e.message)); }, [slug, tick]);
  if (err) return <p className="f-empty">{err}</p>;
  if (!col) return <p className="f-empty">chargement…</p>;

  return (
    <article className="f-thread">
      <div className="f-thing self" data-nav>
        <Vote id={`col-${col.series.slug}`} />
        <div className="entry">
          <p className="title">
            {col.completedAt && <span className="linkflair done">complète</span>}{" "}
            <span className="title-link">{col.series.title}</span> <span className="domain">(collection)</span>
          </p>
          <p className="tagline">sauvegardé par <a className="author you" href={hrefOf({ v: "user", tab: "collections" })}>{me.username}</a>, {col.owned}/{col.total} photos, {col.shardBalance} éclats</p>
          <div className="progress" aria-label={`${col.owned} sur ${col.total}`}><i style={{ width: `${(col.owned / Math.max(1, col.total)) * 100}%` }} /></div>
        </div>
      </div>
      {col.craftCases.length > 0 && (
        <div className="f-submit">
          <p className="as">tirage aux éclats</p>
          <div className="submit-row">
            {col.craftCases.map((k) => (
              <button key={k.slug} className="f-btn" disabled={!!busy || col.shardBalance < k.cost} onClick={() => draw(k.slug, `/api/cases/${k.slug}/craft`, k.name)}>
                {busy === k.slug ? "envoi…" : `${variant(k.name).toLowerCase()} · ${k.cost} éclats`}
              </button>
            ))}
            {fail && <span className="f-error">{fail}</span>}
          </div>
        </div>
      )}
      <SortMenu sort={sort} onSort={setSort} count={col.total} />
      <div className="f-comments">
        {busy && <Pending me={me} n={1} />}
        {posts.map((p) => <DrawnPost key={p.id} post={p} me={me} />)}
        <Tree photos={col.photos} tiers={col.tiers} creator={creator} sort={sort} />
      </div>
    </article>
  );
}
