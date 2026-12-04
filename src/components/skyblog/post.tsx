"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { api, randomClientSeed, type Opening, type OpenResult } from "../types";
import { eur, frameNo, Media } from "../lab/shared";
import { postedAt, SHOUT, Sparkles, Star, WordArt } from "./kit";
import { creditedOr } from "@/lib/draw/duplicates";

/** One comment posted: a paid opening (1 or 10) or a free one bought with paillettes (shards). */
export type Job = {
  id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10;
  seriesSlug: string; seriesTitle: string; caseName: string; priceCents: number | null;
};

/** write: the comment form · send: the upload bar · show: the new article (or the slideshow) · error. */
type Phase = "write" | "send" | "show" | "error";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const LINES = [
  "trop bi1 ton blog ^^ passe sur le mien !!",
  "jkiffe tro tes fotos <3 <3",
  "cc sa va ? bisouxx lache tes coms",
  "1er !!! mdr",
  "trop styl ton blog, je reviendrai :p",
];
const CODE_CHARS = "ABCDEFGHJKLMNPRSTUVWXYZ23456789";
const newCode = () => Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");

export function Post({ job, username, onClose, onAgain, onAlbum }: {
  job: Job; username: string; onClose: () => void; onAgain: () => void; onAlbum: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("write");
  const [text, setText] = useState(() => LINES[Math.floor(Math.random() * LINES.length)]);
  const [code, setCode] = useState(newCode);
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState(false);
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (phase === "write" || phase === "show" || phase === "error") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, onClose]);

  const send = async () => {
    if (typed.trim().toUpperCase() !== code) { setWrong(true); setCode(newCode()); setTyped(""); return; }
    setPhase("send");
    const idem = crypto.randomUUID();
    const url = job.kind === "craft" ? `/api/cases/${job.slug}/craft` : `/api/cases/${job.slug}/open`;
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: job.kind === "open" ? JSON.stringify({ quantity: job.quantity }) : undefined,
    });
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.3 : 1;
    try {
      // After a seed rotation, the browser picks the client seed once the new hash is published.
      const drawn = call().catch(async (e: Error & { code?: string }) => {
        if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
        await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
        return call();
      });
      const [r] = await Promise.all([drawn, wait(1700 * slow)]);
      if (!alive.current) return;
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setRes(r); setAt(new Date()); setPhase("show");
    } catch (e) {
      if (alive.current) { setErr((e as Error).message); setPhase("error"); }
    }
  };

  const best = res ? res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]) : null;
  const top = best?.tier.level ?? 0;
  const what = job.kind === "craft" ? "com gratuit (paillettes)" : job.quantity === 10 ? `10 coms d'un coup · ${eur(job.priceCents ?? 0)}` : `1 com · ${eur(job.priceCents ?? 0)}`;

  return (
    <div className={`skb-veil skb-post-veil is-${phase} top-${phase === "show" ? top : 0}`} role="dialog" aria-modal="true" aria-label="Poster un commentaire">
      {phase === "show" && top >= 3 && <div className="skb-rain" aria-hidden="true">{Array.from({ length: top === 4 ? 26 : 12 }, (_, i) => <Star key={i} style={{ "--x": `${(i * 37) % 100}%`, "--d": `${(i * 0.23) % 2.4}s`, "--t": `${2.2 + (i % 5) * 0.4}s` } as CSSProperties} />)}</div>}

      {(phase === "write" || phase === "send") && (
        <form className="skb-window skb-comment" onSubmit={(e) => { e.preventDefault(); if (phase === "write") void send(); }}>
          <header className="skb-window-bar">
            <span>Poster un commentaire</span>
            {phase === "write" && <button type="button" onClick={onClose} aria-label="Annuler">x</button>}
          </header>
          <div className="skb-comment-body">
            <p className="skb-comment-on">sur l&apos;article <b>{job.seriesTitle}</b> <small>({what})</small></p>
            <label className="skb-field">
              <span>Pseudo</span>
              <input value={`@${username}`} readOnly />
            </label>
            <label className="skb-field">
              <span>Ton com</span>
              <textarea value={text} maxLength={140} rows={3} onChange={(e) => setText(e.target.value)} disabled={phase !== "write"} />
            </label>
            <div className="skb-captcha">
              <span>Recopie le code de sécurité :</span>
              <div className="skb-captcha-row">
                <span className="skb-captcha-img" role="img" aria-label={`Code : ${code.split("").join(" ")}`}>
                  {code.split("").map((ch, i) => <b key={`${code}${i}`} style={{ "--r": `${((i * 47 + code.charCodeAt(i)) % 34) - 17}deg`, "--h": `${(code.charCodeAt(i) * 53) % 360}` } as CSSProperties}>{ch}</b>)}
                </span>
                <input
                  aria-label="Code de sécurité"
                  value={typed}
                  maxLength={5}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  autoFocus
                  disabled={phase !== "write"}
                  onChange={(e) => { setTyped(e.target.value); setWrong(false); }}
                />
                {phase === "write" && <button type="button" className="skb-link" onClick={() => { setCode(newCode()); setTyped(""); }}>autre code</button>}
              </div>
              {wrong && <p className="skb-wrong" role="alert">Code incorrect, recommence !</p>}
            </div>

            {phase === "write" ? (
              <>
                <div className="skb-comment-actions">
                  <button type="submit" className="skb-btn skb-btn-big">Envoyer</button>
                  <button type="button" className="skb-link" onClick={onClose}>Annuler</button>
                </div>
                {job.kind === "open" && (
                  <p className="skb-fine">
                    En envoyant, tu achètes {job.quantity === 10 ? "10 tirages" : "1 tirage"} au hasard ({eur(job.priceCents ?? 0)}, paiement simulé en local), livré tout de suite : pas de rétractation (<Link href="/legal/cgv">CGV</Link>). Ton com reste entre toi et ton album.
                  </p>
                )}
              </>
            ) : (
              <div className="skb-upload" aria-live="polite">
                <p>Envoi en cours... merci de patienter</p>
                <div className="skb-upload-bar"><i /></div>
              </div>
            )}
          </div>
        </form>
      )}

      {phase === "show" && res && at && (
        <div className="skb-result">
          {res.openings.length === 1
            ? <NewArticle o={res.openings[0]} at={at} text={text} username={username} />
            : <Slideshow openings={res.openings} at={at} best={best!} />}
          {res.seriesCompleted && <p className="skb-done-banner"><WordArt level={4} text="ALBUM COMPLET !!!" color="#ff1493" /></p>}
          <div className="skb-result-actions">
            <button className="skb-btn skb-btn-big" onClick={onAgain}>{job.kind === "craft" ? "Re-échanger" : job.quantity === 10 ? "Encore 10 coms" : "Poster un autre com"}</button>
            <button className="skb-btn" onClick={onAlbum}>Voir mon album</button>
            <button className="skb-link skb-on-dark" onClick={onClose}>Fermer</button>
          </div>
        </div>
      )}

      {phase === "error" && (
        <div className="skb-window skb-error" role="alert">
          <header className="skb-window-bar"><span>Erreur</span><button onClick={onClose} aria-label="Fermer">x</button></header>
          <div className="skb-comment-body">
            <p><b>Oups !</b> Ton com n&apos;a pas pu être posté.</p>
            <p className="skb-fine">{err}</p>
            <button className="skb-btn" onClick={onClose}>Retour au blog</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A single draw, published as a new article: the image comes in like a progressive JPEG over a 56k line. */
function NewArticle({ o, at, text, username }: { o: Opening; at: Date; text: string; username: string }) {
  return (
    <article className={`skb-window skb-new lvl-${o.tier.level}`} style={{ "--tc": o.tier.color } as CSSProperties}>
      <header className="skb-window-bar"><span>Nouvel article !</span></header>
      <div className="skb-new-body">
        <p className="skb-new-date">Posté le {postedAt(at)}</p>
        <h2 className="skb-new-title"><WordArt level={o.tier.level} text={SHOUT[o.tier.level] ?? SHOUT[0]} color={o.tier.color} />{o.tier.level >= 2 && <Sparkles n={4 + o.tier.level * 2} seed={o.index + 1} />}</h2>
        <Print o={o} big />
        <blockquote className="skb-mycom"><b>@{username}</b> {text || "..."}</blockquote>
      </div>
    </article>
  );
}

/** The photo in its glitter frame, with the rarity sticker and what it gave. */
function Print({ o, big = false }: { o: Opening; big?: boolean }) {
  return (
    <figure className={`skb-print${big ? " is-big" : ""} lvl-${o.tier.level}`} style={{ "--tc": o.tier.color } as CSSProperties}>
      <div className="skb-print-frame">
        <div className="skb-print-load">
          <Media className="skb-print-blur" src={o.photo.imageUrl} kind={o.photo.kind} alt="" />
          <Media className="skb-print-img" src={o.photo.imageUrl} kind={o.photo.kind} alt={o.photo.title} />
        </div>
        <span className="skb-print-loading" aria-hidden="true">chargement de l&apos;image...</span>
      </div>
      <figcaption>
        <span className="skb-print-no">#{frameNo(o.photo.number)}</span> {o.photo.title}
        <span className="skb-print-tier"><i />{o.tier.label}</span>
        <span className={`skb-print-what${o.isNew ? " is-new" : ""}`}>{o.isNew ? "NOUVELLE !" : creditedOr(o, (n) => `déjà dans l'album · +${n} paillettes`, "déjà dans l'album")}</span>
      </figcaption>
    </figure>
  );
}

/** Ten draws as a slideshow with cross-fades, then the whole set. */
function Slideshow({ openings, at, best }: { openings: Opening[]; at: Date; best: Opening }) {
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [all, setAll] = useState(false);
  const n = openings.length;

  useEffect(() => {
    if (!playing || all) return;
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.5 : 1;
    const t = setTimeout(() => { if (i < n - 1) setI(i + 1); else { setPlaying(false); setAll(true); } }, (i === 0 ? 3200 : 2900) * slow);
    return () => clearTimeout(t);
  }, [i, playing, all, n]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (all) return;
      if (e.key === "ArrowRight") { setPlaying(false); setI((x) => Math.min(n - 1, x + 1)); }
      if (e.key === "ArrowLeft") { setPlaying(false); setI((x) => Math.max(0, x - 1)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [all, n]);

  return (
    <article className={`skb-window skb-new skb-slides lvl-${best.tier.level}`} style={{ "--tc": best.tier.color } as CSSProperties}>
      <header className="skb-window-bar"><span>Diaporama : 10 nouvelles photos</span></header>
      <div className="skb-new-body">
        <p className="skb-new-date">Posté le {postedAt(at)}</p>
        {!all ? (
          <>
            <div className="skb-slide-stage" aria-live="polite">
              {openings.map((o, k) => (
                <div key={o.index} className={`skb-slide${k === i ? " is-on" : ""}`} aria-hidden={k !== i}>
                  {Math.abs(k - i) <= 1 && <Print o={o} big />}
                  {k === i && <p className="skb-slide-shout"><WordArt level={o.tier.level} text={SHOUT[o.tier.level] ?? SHOUT[0]} color={o.tier.color} /></p>}
                </div>
              ))}
            </div>
            <div className="skb-slide-ctl">
              <button onClick={() => { setPlaying(false); setI(Math.max(0, i - 1)); }} disabled={i === 0} aria-label="Photo précédente">&lt;&lt;</button>
              <button onClick={() => setPlaying(!playing)} aria-label={playing ? "Pause" : "Lecture"}>{playing ? "pause" : "lecture"}</button>
              <button onClick={() => { setPlaying(false); setI(Math.min(n - 1, i + 1)); }} disabled={i === n - 1} aria-label="Photo suivante">&gt;&gt;</button>
              <span>photo {i + 1}/{n}</span>
              <button className="skb-link" onClick={() => setAll(true)}>tout voir</button>
            </div>
            <ol className="skb-slide-dots" aria-hidden="true">
              {openings.map((o, k) => <li key={o.index} className={k === i ? "is-on" : k < i ? "is-seen" : ""} style={{ "--tc": o.tier.color } as CSSProperties} />)}
            </ol>
          </>
        ) : (
          <>
            <h2 className="skb-new-title"><WordArt level={best.tier.level} text={SHOUT[best.tier.level] ?? SHOUT[0]} color={best.tier.color} />{best.tier.level >= 2 && <Sparkles n={8} seed={3} />}</h2>
            <ol className="skb-slide-all">
              {openings.map((o) => <li key={o.index}><Print o={o} /></li>)}
            </ol>
          </>
        )}
      </div>
    </article>
  );
}
