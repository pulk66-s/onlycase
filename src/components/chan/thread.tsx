"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fxLevel } from "@/lib/rarity";
import type { MediaKind } from "@/lib/media";
import { api, PITY_DISABLED, randomClientSeed, type CaseData, type Collection, type HistoryItem, type MarketCase, type Opening, type OpenResult, type Profile } from "../types";
import { eur, pct } from "../lab/shared";
import { Waiver } from "./waiver";
import { bare, fileName, getNo, GETS, hash, hrefOf, repeats, stamp } from "./lib";
import { creditedOr } from "@/lib/draw/duplicates";

type Line = HistoryItem & { caseName: string };
/** A post made during this visit: its number is drawn from the pulled rarity. */
type Fresh = { no: number; at: Date; o: Opening; name: string; sage: boolean; comment: string; complete: boolean };
type Status = { s: "idle" } | { s: "sending"; pct: number } | { s: "posted"; n: number } | { s: "error"; msg: string };
type Choice = "1" | "10" | `craft:${string}`;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slow = () => (typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.2 : 1);
/** How long a fresh post number spins before it lands. */
const ROLL_MS = 1300;
const SHOWN_HISTORY = 8;

/** One case as a thread: the creator's OP, one reply per photo of the series, then the viewer's pulls, each quoting the photo it drew. */
export function Thread({ slug, me, cases, boards, onPosted }: { slug: string; me: Profile; cases: MarketCase[]; boards: { code: string; handle: string }[]; onPosted: () => void }) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [hist, setHist] = useState<Line[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const [fresh, setFresh] = useState<Fresh[]>([]);
  const [qr, setQr] = useState(false);
  const [status, setStatus] = useState<Status>({ s: "idle" });
  const [form, setForm] = useState({ name: "", options: "", comment: "" });
  const [choice, setChoice] = useState<Choice>("1");
  const [waiver, setWaiver] = useState<Choice | null>(null);
  const [waived, setWaived] = useState(me.withdrawalWaived);
  const [banner, setBanner] = useState<{ level: number; label: string; color: string } | null>(null);
  const [allHistory, setAllHistory] = useState(false);
  const alive = useRef(true);
  const lastNo = useRef(0);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, rev]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);
  // Earlier pulls are fetched once: the ones made during this visit are already on the page as fresh posts.
  const caseName = d?.case.name;
  useEffect(() => {
    if (caseName) api<{ openings: Line[] }>(`/api/me/history?pageSize=100&q=${encodeURIComponent(caseName)}`).then((r) => setHist(r.openings.filter((o) => o.caseName === caseName).reverse())).catch(() => {});
  }, [caseName]);

  /** Post numbers: the OP is stable per series, photos follow it, then every pull lands the GET of its rarity. */
  const nums = useMemo(() => {
    if (!d || !col) return null;
    const op = 40_000_000 + (hash(d.series.slug) % 8_000_000);
    const photo = new Map<number, number>();
    let n = op;
    for (const p of [...col.photos].sort((a, b) => a.number - b.number)) { n += 1 + (hash(p.id) % 23); photo.set(p.number, n); }
    n += 40;
    const past = hist.map((h) => {
      const level = fxLevel(Math.max(0, d.rarities.findIndex((r) => r.label === h.rarity.label)), d.rarities.length);
      n = getNo(n + 1 + (hash(h.id) % 17), level, hash(h.id));
      return { h, no: n, level };
    });
    return { op, photo, past, last: n };
  }, [d, col, hist]);
  useEffect(() => { if (nums && nums.last > lastNo.current) lastNo.current = nums.last; }, [nums]);

  // A post appearing at the bottom of the thread scrolls into view.
  useEffect(() => {
    const f = fresh[fresh.length - 1];
    if (f) document.getElementById(`p${f.no}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [fresh]);
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), 3600);
    return () => clearTimeout(t);
  }, [banner]);

  const quotes = useQuotePreview();

  const run = useCallback(async (c: Choice) => {
    if (!d || !col) return;
    const craft = c.startsWith("craft:") ? c.slice(6) : null;
    const idem = crypto.randomUUID();
    const url = craft ? `/api/cases/${craft}/craft` : `/api/cases/${d.case.slug}/open`;
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: craft ? undefined : JSON.stringify({ quantity: c === "10" ? 10 : 1 }),
    });
    // After a seed rotation, the browser picks the client seed once the new hash is published.
    const drawn = call().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return call();
    });
    let p = 0;
    setStatus({ s: "sending", pct: 0 });
    const tick = setInterval(() => { p = Math.min(93, p + 6 + Math.random() * 10); setStatus({ s: "sending", pct: Math.round(p) }); }, 110);
    let r: OpenResult & { redirectUrl?: string };
    try {
      [r] = await Promise.all([drawn, wait(1100 * slow())]);
    } catch (e) {
      setStatus({ s: "error", msg: (e as Error).message });
      return;
    } finally { clearInterval(tick); }
    if (r.redirectUrl) { location.href = r.redirectUrl; return; }
    if (!alive.current) return;
    setStatus({ s: "sending", pct: 100 });

    const tripName = tripcode(form.name.trim());
    const sage = form.options.trim().toLowerCase() === "sage";
    const comment = form.comment.trim();
    setForm((f) => ({ ...f, comment: "" }));
    let n = lastNo.current;
    for (const [i, o] of r.openings.entries()) {
      n = getNo(n + 1 + (hash(`${r.purchaseId}${i}`) % 29), o.tier.level, hash(`${o.photo.id}${i}`));
      const post: Fresh = { no: n, at: new Date(), o, name: tripName, sage, comment: i === 0 ? comment : "", complete: r.seriesCompleted && i === r.openings.length - 1 };
      await wait((i ? 420 : 120) * slow());
      if (!alive.current) return;
      setFresh((f) => [...f, post]);
    }
    lastNo.current = n;
    setStatus({ s: "posted", n: r.openings.length });
    await wait((ROLL_MS + 250) * slow());
    if (!alive.current) return;
    const best = r.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), r.openings[0]);
    if (best.tier.level > 0) setBanner({ level: best.tier.level, label: best.tier.label, color: best.tier.color });
    setRev((v) => v + 1);
    onPosted();
  }, [d, col, form, onPosted]);

  const submit = () => {
    if (status.s === "sending") return;
    if (!choice.startsWith("craft:") && !waived) { setWaiver(choice); return; }
    void run(choice);
  };

  if (err) return <p className="loading error">Erreur : {err}. [<a href={hrefOf({ v: "catalog", board: "oc" })}>Retour</a>]</p>;
  if (!d || !col || !nums) return <p className="loading">Chargement du thread…</p>;

  const board = boards.find((b) => b.handle === d.creator.handle)?.code ?? "oc";
  const variants = cases.filter((c) => c.series.slug === d.series.slug);
  const banned = me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date() ? new Date(me.selfExcludedUntil) : null;
  const locked = !d.case.active;
  const owned = col.photos.filter((p) => p.quantity > 0).length;
  const yours = [...nums.past.map((x) => ({ no: x.no, photo: x.h.photo.number })), ...fresh.map((f) => ({ no: f.no, photo: f.o.photo.number }))];
  const backlinks = (photo: number) => yours.filter((y) => y.photo === photo).map((y) => y.no);
  const past = allHistory ? nums.past : nums.past.slice(-SHOWN_HISTORY);
  const hidden = nums.past.length - past.length;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const pity = [
    { label: d.guaranteeTier.label, color: d.guaranteeTier.color, every: d.pity.rareEvery, left: d.me?.rareGuaranteedIn },
    { label: d.topTier.label, color: d.topTier.color, every: d.pity.hard, left: d.me?.legendaryGuaranteedIn },
  ].filter((x) => x.every < PITY_DISABLED && x.left != null);
  const reply = (
    <div className="postreply">
      {banned ? (
        <p className="redtext">Vous êtes banni de ce board (auto-exclusion) jusqu&apos;au {banned.toLocaleDateString("fr-FR")}. Cette pause ne peut pas être levée.</p>
      ) : locked ? (
        <p>Thread archivé. Vous ne pouvez plus répondre.</p>
      ) : (
        <>[<button className="linkbtn big" onClick={() => setQr(true)}>Répondre au thread</button>]</>
      )}
    </div>
  );
  const nav = (
    <div className="navlinks">
      [<a href={hrefOf({ v: "catalog", board })}>Retour</a>] [<a href={hrefOf({ v: "catalog", board })}>Catalogue</a>]{" "}
      [<button className="linkbtn" onClick={() => setRev((v) => v + 1)}>Mettre à jour</button>]
      <span className="tstats" title="Réponses / Images à vous / Posteurs">{col.photos.length} / {owned} / {yours.length ? 2 : 1}</span>
    </div>
  );

  return (
    <section className="thread-page" onMouseOver={quotes.over} onMouseOut={quotes.out} onClick={quotes.click}>
      {reply}
      <hr />
      {nav}
      <hr />

      <div className="thread">
        <Post
          op no={nums.op} name={bare(d.creator.displayName)} capcode="Créateur" subject={d.series.title}
          file={d.series.coverUrl ? { thumb: d.series.coverUrl, full: d.series.coverUrl, kind: "image", name: fileName(0, d.series.title, "image") } : undefined}
        >
          {d.series.description && <>{d.series.description}<br /><br /></>}
          <Q>{d.series.photoCount} photos, {d.rarities.length} raretés</Q>
          {d.rarities.map((r) => (
            <Q key={r.key}><b style={{ color: r.color }}>{r.label}</b> : {r.photoCount} photo{r.photoCount > 1 ? "s" : ""}, {pct(r.baseRate)} ({pct(r.consolidatedRate)} avec garantie)</Q>
          ))}
          {pity.map((x) => <Q key={x.label}>{x.label} garantie dans {x.left} post{x.left! > 1 ? "s" : ""}</Q>)}
          <Q>bobine {d.case.name.split(" — ").pop()} : {eur(d.case.priceCents)} le post, {eur(d.case.bundlePriceCents)} les 10{discount > 0 ? ` (-${discount} %)` : ""}</Q>
          <Q>{col.shardBalance} éclats sur cette série</Q>
          {variants.length > 1 && (
            <span className="variants">
              <br />Autres bobines :{" "}
              {variants.map((v) => (v.slug === d.case.slug
                ? <b key={v.slug}>[{v.name.split(" — ").pop()}]</b>
                : <span key={v.slug}>[<a href={hrefOf({ v: "thread", slug: v.slug })}>{v.name.split(" — ").pop()}</a>]</span>)).reduce<ReactNode[]>((a, x) => [...a, " ", x], [])}
            </span>
          )}
          <br /><span className="fine">Tirage aléatoire, sans valeur monétaire. [<Link href="/legal/jeu-responsable">Probabilités</Link>] [<Link href="/legal/cgv">CGV</Link>]</span>
        </Post>

        {[...col.photos].sort((a, b) => a.number - b.number).map((p) => {
          const tier = col.tiers.find((t) => t.key === p.rarity) ?? { label: p.rarity, color: "inherit" };
          const has = p.quantity > 0;
          const teaser = d.previews.find((x) => x.id === p.id)?.previewUrl;
          const file: FileInfo = p.removed
            ? { deleted: true, thumb: "", full: "", kind: p.kind, name: "" }
            : has && p.imageUrl
              ? { thumb: p.thumbUrl ?? p.imageUrl, full: p.imageUrl, kind: p.thumbUrl ? "image" : p.kind, fullKind: p.kind, name: fileName(p.number, p.title, p.kind) }
              : { spoiler: true, thumb: teaser ?? "", full: "", kind: "image", name: "spoiler.png" };
          return (
            <Post key={p.id} no={nums.photo.get(p.number)!} name={bare(d.creator.displayName)} capcode="Créateur" file={file} backlinks={backlinks(p.number)} dim={!has}>
              <b>{p.title}</b>{p.isBonus && <span className="bonus"> (bonus)</span>}<br />
              <b style={{ color: tier.color }}>{tier.label}</b>
              {has ? (p.quantity > 1 && <><br /><Q>×{p.quantity} dans ta collection</Q></>) : <><br /><Q>pas encore tirée</Q></>}
            </Post>
          );
        })}

        {hidden > 0 && (
          <p className="omitted">
            {hidden} réponse{hidden > 1 ? "s" : ""} omise{hidden > 1 ? "s" : ""}. [<button className="linkbtn" onClick={() => setAllHistory(true)}>Cliquez ici</button>] pour tout voir.
          </p>
        )}
        {past.map(({ h, no, level }) => {
          const ph = col.photos.find((p) => p.number === h.photo.number);
          const src = ph && !ph.removed ? ph.thumbUrl ?? ph.imageUrl : null;
          return (
            <Post key={h.id} you no={no} name="Anonyme" at={new Date(h.at)} get={level}
              file={src ? { thumb: src, full: ph!.imageUrl ?? src, kind: ph!.thumbUrl ? "image" : ph!.kind, fullKind: ph!.kind, name: fileName(h.photo.number, h.photo.title, ph!.kind) } : undefined}>
              <QuoteLink no={nums.photo.get(h.photo.number)} /><br />
              <b style={{ color: h.rarity.color }}>{h.rarity.label}</b><br />
              <Q>{h.isNew ? "nouvelle" : creditedOr(h, (n) => `doublon, +${n} éclats`, "doublon")}</Q>
              {level > 0 && <Q>{GETS[level]}</Q>}
            </Post>
          );
        })}
        {fresh.map((f) => <FreshPost key={f.no} f={f} photoNo={nums.photo.get(f.o.photo.number)} />)}
      </div>

      <hr />
      {nav}
      <hr />
      {reply}

      {qr && !banned && !locked && (
        <QuickReply
          opNo={nums.op} d={d} col={col} form={form} setForm={setForm} choice={choice} setChoice={setChoice}
          status={status} discount={discount} onSubmit={submit} onClose={() => setQr(false)}
        />
      )}
      {waiver && <Waiver onCancel={() => setWaiver(null)} onOk={() => { const c = waiver; setWaiver(null); setWaived(true); void run(c); }} />}
      {banner && (
        <button className={`getbanner lvl-${banner.level}`} style={{ "--tc": banner.color } as React.CSSProperties} onClick={() => setBanner(null)}>
          <span className="get-word">{GETS[banner.level].toUpperCase()}</span>
          <span className="get-sub"><b>{banner.label}</b> check &apos;em</span>
        </button>
      )}
      {quotes.node}
    </section>
  );
}

/** A greentext line. */
function Q({ children }: { children: ReactNode }) {
  return <><span className="quote">&gt;{children}</span><br /></>;
}

function QuoteLink({ no, you = false }: { no?: number; you?: boolean }) {
  if (!no) return null;
  return <a className="quotelink" href={`#p${no}`} data-no={no}>&gt;&gt;{no}{you && " (You)"}</a>;
}

/* ---------- Posts ---------- */

type FileInfo = { thumb: string; full: string; kind: MediaKind; fullKind?: MediaKind; name: string; spoiler?: boolean; deleted?: boolean };

function Post({ op = false, you = false, no, name, capcode, subject, at, file, backlinks = [], get = 0, dim = false, sage = false, rolling, children }: {
  op?: boolean; you?: boolean; no: number; name: string; capcode?: string; subject?: string; at?: Date; file?: FileInfo; backlinks?: number[];
  get?: number; dim?: boolean; sage?: boolean; rolling?: ReactNode; children: ReactNode;
}) {
  const info = (
    <div className="postinfo">
      {subject && <span className="subject">{subject} </span>}
      <span className={`name${capcode ? " capcode" : ""}${sage ? " sage" : ""}`}>{name}</span>
      {capcode && <span className="capcode"> ## {capcode}</span>}
      {you && <span className="you-tag"> (You)</span>}
      {at && <span className="dt"> {stamp(at)}</span>}
      <span className="postnum"> {rolling ?? <a href={`#p${no}`} onClick={(e) => e.preventDefault()}>No.<Digits n={no} /></a>}</span>
      {get > 0 && <span className="get-flag"> {GETS[get].toUpperCase()}</span>}
      {backlinks.length > 0 && <span className="backlinks">{backlinks.map((b) => <span key={b}> <QuoteLink no={b} you /></span>)}</span>}
    </div>
  );
  return (
    <div className={`postcontainer${op ? " opc" : " replyc"}`}>
      {!op && <span className="sidearrows" aria-hidden="true">&gt;&gt;</span>}
      <article id={`p${no}`} className={`post${op ? " op" : " reply"}${you ? " yours" : ""}${dim ? " dim" : ""}${get >= 2 ? ` gotget get-${get}` : ""}`}>
        {!op && info}
        {file && <File f={file} op={op} />}
        {op && info}
        <blockquote className="postmessage">{children}</blockquote>
      </article>
    </div>
  );
}

/** The trailing repeated digits of a GET, highlighted. */
function Digits({ n }: { n: number }) {
  const s = String(n);
  const k = repeats(n);
  if (k < 2) return <>{s}</>;
  return <>{s.slice(0, -k)}<span className="getdigits">{s.slice(-k)}</span></>;
}

function File({ f, op }: { f: FileInfo; op: boolean }) {
  const [open, setOpen] = useState(false);
  const [dims, setDims] = useState<string | null>(null);
  if (f.deleted) return <div className="file"><div className="filedeleted">Fichier supprimé.</div></div>;
  if (f.spoiler) {
    return (
      <div className="file">
        <div className="fileText">Fichier : <span className="spoilername">Spoiler Image</span></div>
        <div className={`spoiler${f.thumb ? " has-teaser" : ""}`}>{f.thumb ? <img src={f.thumb} alt="" draggable={false} /> : null}<span>SPOILER</span></div>
      </div>
    );
  }
  const fullKind = f.fullKind ?? f.kind;
  return (
    <div className={`file${open ? " expanded" : ""}`}>
      <div className="fileText">
        Fichier : <a href={f.full} target="_blank" rel="noreferrer">{f.name}</a> ({dims ?? (fullKind === "video" ? "WebM" : "JPG")})
      </div>
      <button className={`fileThumb${op ? " opthumb" : ""}`} onClick={() => setOpen((o) => !o)} aria-label={open ? "Réduire" : "Agrandir"}>
        {open ? (
          fullKind === "video"
            ? <video src={f.full} controls autoPlay loop playsInline className="full" onLoadedMetadata={(e) => setDims(`${e.currentTarget.videoWidth}x${e.currentTarget.videoHeight}`)} />
            : <img src={f.full} alt="" className="full" draggable={false} onLoad={(e) => setDims(`${e.currentTarget.naturalWidth}x${e.currentTarget.naturalHeight}`)} />
        ) : f.kind === "video" ? (
          <video src={f.thumb} muted playsInline preload="metadata" />
        ) : (
          <img src={f.thumb} alt="" loading="lazy" draggable={false} onLoad={(e) => { if (f.thumb === f.full) setDims(`${e.currentTarget.naturalWidth}x${e.currentTarget.naturalHeight}`); }} />
        )}
      </button>
    </div>
  );
}

/** A post made just now: its number spins and lands on the GET, then the image and the rarity show. */
function FreshPost({ f, photoNo }: { f: Fresh; photoNo?: number }) {
  const [shown, setShown] = useState<string>(() => "-".repeat(String(f.no).length));
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    const s = String(f.no);
    const ms = ROLL_MS * slow();
    const t0 = performance.now();
    const id = setInterval(() => {
      const t = (performance.now() - t0) / ms;
      if (t >= 1) { clearInterval(id); setShown(s); setLanded(true); return; }
      const fixed = Math.floor(t * s.length);
      setShown(s.slice(0, fixed) + Array.from({ length: s.length - fixed }, () => Math.floor(Math.random() * 10)).join(""));
    }, 40);
    return () => clearInterval(id);
  }, [f.no]);

  const o = f.o;
  const level = landed ? o.tier.level : 0;
  return (
    <div className={`freshwrap${landed ? " landed" : " rolling"}`}>
      <Post
        you no={f.no} name={f.name || "Anonyme"} at={f.at} get={level} sage={f.sage}
        rolling={landed ? undefined : <span className="rollno">No.{shown}</span>}
        file={landed ? { thumb: o.photo.imageUrl, full: o.photo.imageUrl, kind: o.photo.kind, name: fileName(o.photo.number, o.photo.title, o.photo.kind) } : { spoiler: true, thumb: "", full: "", kind: "image", name: "" }}
      >
        <QuoteLink no={photoNo} /><br />
        {f.comment && <>{f.comment.split("\n").map((l, i) => (l.startsWith(">") ? <span key={i} className="quote">{l}<br /></span> : <span key={i}>{l}<br /></span>))}</>}
        {landed ? (
          <>
            <b style={{ color: o.tier.color }}>{o.tier.label}</b><br />
            <Q>{o.isNew ? "nouvelle" : creditedOr(o, (n) => `doublon, +${n} éclats`, "doublon")}</Q>
            {level > 0 && <Q>{level > 1 ? `${GETS[level]}, check 'em` : GETS[level]}</Q>}
            {f.complete && <span className="banned">(L&apos;UTILISATEUR A COMPLÉTÉ CETTE SÉRIE)</span>}
          </>
        ) : <span className="posting">…</span>}
      </Post>
    </div>
  );
}

/** "name#secret" gives a stable tripcode, as on any board. */
function tripcode(raw: string) {
  const i = raw.indexOf("#");
  if (i < 0) return raw;
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789./";
  let h = hash(raw.slice(i + 1)), out = "";
  for (let k = 0; k < 10; k++) { out += abc[h % 64]; h = hash(out + h); }
  return `${raw.slice(0, i) || "Anonyme"} !${out}`;
}

/* ---------- Quote preview: hovering >>123 shows the post, clicking jumps to it ---------- */

function useQuotePreview() {
  const [pv, setPv] = useState<{ html: string; x: number; y: number } | null>(null);
  const target = (e: React.MouseEvent) => (e.target as HTMLElement).closest<HTMLAnchorElement>("a.quotelink");
  return {
    over: (e: React.MouseEvent) => {
      const a = target(e);
      const post = a && document.getElementById(`p${a.dataset.no}`);
      if (!a || !post) return;
      const r = a.getBoundingClientRect();
      setPv({ html: post.outerHTML.replace(/ id="p\d+"/, ""), x: Math.min(r.right + 6, window.innerWidth - 420), y: r.top });
      post.classList.add("highlight");
    },
    out: (e: React.MouseEvent) => {
      const a = target(e);
      if (!a) return;
      setPv(null);
      document.getElementById(`p${a.dataset.no}`)?.classList.remove("highlight");
    },
    click: (e: React.MouseEvent) => {
      const a = target(e);
      if (!a) return;
      e.preventDefault();
      const post = document.getElementById(`p${a.dataset.no}`);
      post?.scrollIntoView({ behavior: "smooth", block: "center" });
      setPv(null);
    },
    // The preview is a copy of a post already rendered on the page.
    node: pv && <div className="qpreview" style={{ left: pv.x, top: pv.y }} dangerouslySetInnerHTML={{ __html: pv.html }} />,
  };
}

/* ---------- Quick Reply: the posting form is the opening button ---------- */

function QuickReply({ opNo, d, col, form, setForm, choice, setChoice, status, discount, onSubmit, onClose }: {
  opNo: number; d: CaseData; col: Collection; form: { name: string; options: string; comment: string };
  setForm: (f: (x: { name: string; options: string; comment: string }) => { name: string; options: string; comment: string }) => void;
  choice: Choice; setChoice: (c: Choice) => void; status: Status; discount: number; onSubmit: () => void; onClose: () => void;
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sending = status.s === "sending";
  const crafts = col.craftCases;
  const price = choice === "10" ? d.case.bundlePriceCents : choice === "1" ? d.case.priceCents : null;

  return (
    <div className="qr" ref={box} style={pos ? { left: pos.x, top: pos.y, right: "auto" } : undefined} role="dialog" aria-label="Réponse rapide">
      <div
        className="qr-head"
        onPointerDown={(e) => {
          const r = box.current!.getBoundingClientRect();
          drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => { if (drag.current) setPos({ x: Math.max(0, e.clientX - drag.current.dx), y: Math.max(0, e.clientY - drag.current.dy) }); }}
        onPointerUp={() => { drag.current = null; }}
      >
        <span>Répondre au thread No.{opNo}</span>
        <button className="qr-x" onClick={onClose} aria-label="Fermer">×</button>
      </div>
      <form className="qr-form" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        <input placeholder="Nom" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} autoComplete="off" />
        <input placeholder="Options" value={form.options} onChange={(e) => setForm((f) => ({ ...f, options: e.target.value }))} autoComplete="off" />
        <textarea placeholder="Commentaire" rows={4} value={form.comment} onChange={(e) => setForm((f) => ({ ...f, comment: e.target.value }))} />
        <div className="qr-file">
          <select value={choice} onChange={(e) => setChoice(e.target.value as Choice)} aria-label="Tirage">
            <option value="1">1 photo au hasard, {eur(d.case.priceCents)}</option>
            <option value="10">10 photos, {eur(d.case.bundlePriceCents)}{discount > 0 ? ` (-${discount} %)` : ""}</option>
            {crafts.map((k) => (
              <option key={k.slug} value={`craft:${k.slug}`} disabled={col.shardBalance < k.cost}>
                {k.name.split(" — ").pop()}, {k.cost} éclats{col.shardBalance < k.cost ? ` (il en manque ${k.cost - col.shardBalance})` : ""}
              </option>
            ))}
          </select>
          <button type="submit" disabled={sending}>{sending ? `${status.pct} %` : "Poster"}</button>
        </div>
        {sending && <div className="qr-progress" style={{ "--p": `${status.pct}%` } as React.CSSProperties} />}
        {status.s === "posted" && <p className="qr-ok">{status.n > 1 ? `${status.n} posts envoyés.` : "Post envoyé."}</p>}
        {status.s === "error" && <p className="qr-err">Erreur : {status.msg}</p>}
        <p className="qr-fine">
          {price != null
            ? <>Poster débite {eur(price)}, livré tout de suite : pas de rétractation (<Link href="/legal/cgv">CGV</Link>). Tirage aléatoire (<Link href="/legal/jeu-responsable">probabilités</Link>).</>
            : <>Tirage gratuit payé en éclats de la série ({col.shardBalance} dispo).</>}
        </p>
      </form>
    </div>
  );
}
