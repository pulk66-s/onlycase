"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { api, randomClientSeed, type Opening, type OpenResult } from "../types";
import { Halftone, Media, no, Ransom, rnd, Tape } from "./shared";
import { creditedOr } from "@/lib/draw/duplicates";

/** One go at the copier: a paid opening (1 or 10 copies) or a free one paid with shards. */
export type Job = { id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10; seriesSlug: string; seriesTitle: string; caseName: string; spot: string };

/** lid: the lid comes down · scan: the light bar sweeps · out: the copies slide out, black only · riso: the colour drum passes · done: stamped. */
type Phase = "lid" | "scan" | "out" | "riso" | "done" | "error";
const ORDER: Phase[] = ["lid", "scan", "out", "riso", "done"];
const LCD: Record<Phase, string> = { lid: "PRÊT", scan: "COPIE", out: "SORTIE", riso: "COULEUR", done: "FINI", error: "BOURRAGE" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Loads a photo before its copy comes out, so the halftone is drawn as the sheet slides. */
const preload = (src: string) => new Promise<void>((done) => { const i = new Image(); i.onload = i.onerror = () => done(); i.src = src; });

export function Copier({ job, onClose, onAgain, onCollage }: { job: Job; onClose: () => void; onAgain: () => void; onCollage: () => void }) {
  const [phase, setPhase] = useState<Phase>("lid");
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Opening | null>(null);
  const [poster, setPoster] = useState<Opening | null>(null);

  useEffect(() => {
    let alive = true;
    const idem = crypto.randomUUID();
    const url = job.kind === "craft" ? `/api/cases/${job.slug}/craft` : `/api/cases/${job.slug}/open`;
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: job.kind === "open" ? JSON.stringify({ quantity: job.quantity }) : undefined,
    });
    // After a seed rotation, the browser picks the client seed once the new hash is published.
    const drawn = call().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return call();
    });
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.25 : 1;
    (async () => {
      await wait(850 * slow); if (!alive) return;
      setPhase("scan");
      const loaded = drawn.then((r) => Promise.race([Promise.all(r.openings.filter((o) => o.photo.kind !== "video").map((o) => preload(o.photo.imageUrl))), wait(4000)]));
      const [r] = await Promise.all([drawn, loaded, wait(1900 * slow)]);
      if (!alive) return;
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setRes(r); setPhase("out");
      // Ten copies come out 220 ms apart, each in 900 ms.
      await wait((r.openings.length > 1 ? r.openings.length * 220 + 1000 : 1300) * slow); if (!alive) return;
      setPhase("riso");
      await wait(1600 * slow); if (!alive) return;
      setPhase("done");
      const best = r.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), r.openings[0]);
      if (best.tier.level >= 4) { await wait(r.openings.length > 1 ? 1900 * slow : 900 * slow); if (alive) setPoster(best); }
    })().catch((e: Error) => { if (alive) { setErr(e.message); setPhase("error"); } });
    return () => { alive = false; };
  }, [job]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (phase !== "done" && phase !== "error")) return;
      if (poster) setPoster(null); else if (zoom) setZoom(null); else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, zoom, poster, onClose]);

  const best = res ? res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]) : null;
  const top = best?.tier.level ?? 0;
  const past = (p: Phase) => ORDER.indexOf(phase) >= ORDER.indexOf(p);
  const count = job.quantity === 10 ? "10" : "01";

  return (
    <div
      className={`zc is-${phase} top-${top}${res && res.openings.length > 1 ? " is-ten" : ""}`}
      role="dialog" aria-modal="true" aria-label="Photocopieuse"
      style={{ "--spot": job.spot, "--tc": best?.tier.color ?? job.spot } as CSSProperties}
    >
      <div className="zc-room" aria-hidden="true" />
      <header className="zc-head">
        <span className="zc-what">{job.kind === "craft" ? "Copie aux éclats" : "Photocopie"}, {job.caseName}</span>
        <span className="zc-lcd" aria-live="polite"><b>{LCD[phase]}</b><i>{count}</i></span>
      </header>

      {!past("out") && phase !== "error" && (
        <div className="zc-machine" aria-hidden="true">
          <div className="zc-glass"><span className="zc-beam" /></div>
          <div className="zc-lid">
            <span className="zc-lid-note">Interdit de photocopier les billets</span>
            <Tape className="zc-lid-tape" />
          </div>
          <div className="zc-panel"><span className="zc-start" /><span className="zc-keys" /></div>
        </div>
      )}

      {res && past("out") && (
        <div className="zc-tray">
          <span className="zc-slot" aria-hidden="true" />
          {res.openings.length === 1 ? (
            <Copy o={res.openings[0]} i={0} spot={job.spot} big />
          ) : (
            <div className="zc-strip">
              {res.openings.map((o, i) => (
                <button key={o.index} className="zc-cell" disabled={phase !== "done"} onClick={() => setZoom(o)} aria-label={`Agrandir ${o.photo.title}`}>
                  <Copy o={o} i={i} spot={job.spot} />
                </button>
              ))}
            </div>
          )}
          {phase === "riso" && <span className="zc-sweep" aria-hidden="true" />}
        </div>
      )}

      {phase === "done" && res && (
        <footer className="zc-out">
          {res.seriesCompleted && <Ransom as="p" className="zc-complete" text="Série complète !" />}
          <div className="zc-actions">
            <button className="z-btn z-btn-ink" onClick={onAgain}>{job.kind === "craft" ? "Encore une aux éclats" : job.quantity === 10 ? "Encore 10 copies" : "Encore une copie"}</button>
            <button className="z-btn" onClick={onCollage}>Coller dans mes collages</button>
            <button className="z-btn" onClick={onClose}>Fermer</button>
          </div>
        </footer>
      )}

      {phase === "error" && (
        <div className="zc-jam">
          <Ransom as="p" text="Bourrage papier" />
          <p className="zc-jam-msg">{err}</p>
          <button className="z-btn z-btn-ink" onClick={onClose}>Ouvrir le capot</button>
        </div>
      )}

      {zoom && !poster && (
        <button className="zc-zoom" onClick={() => setZoom(null)} aria-label="Fermer">
          <Copy o={zoom} i={0} spot={job.spot} big />
        </button>
      )}

      {poster && <Poster o={poster} spot={job.spot} onClose={() => setPoster(null)} />}
    </div>
  );
}

/** One copy out of the tray: black halftone first, then the colour pass, then the stamps of its rarity. */
function Copy({ o, i, spot, big = false }: { o: Opening; i: number; spot: string; big?: boolean }) {
  const lvl = o.tier.level;
  const seed = o.photo.number * 31 + o.index;
  const style = { "--d": `${i * 220}ms`, "--rot": `${(rnd(seed, 1) - 0.5) * (big ? 3 : 7)}deg`, "--tc": o.tier.color } as CSSProperties;
  return (
    <figure className={`zc-copy lvl-${lvl}${big ? " big" : ""}`} style={style}>
      <div className="zc-print">
        <div className="zc-colour">
          <Media className="zc-img" src={o.photo.imageUrl} kind={o.photo.kind} alt={o.photo.title} />
          <Halftone className="zc-spot" src={o.photo.imageUrl} kind={o.photo.kind} ink={spot} cell={big ? 9 : 6} angle={75} />
        </div>
        <Halftone className="zc-black" src={o.photo.imageUrl} kind={o.photo.kind} cell={big ? 7 : 4.5} />
      </div>
      <figcaption>
        <span className="zc-no">Copie n°{no(o.photo.number)}</span>
        <span className="zc-title">{o.photo.title}</span>
        <span className="zc-note">{o.tier.label}, {o.isNew ? "nouvelle" : creditedOr(o, (n) => `double, +${n} éclats`, "double")}</span>
      </figcaption>
      {lvl >= 1 && lvl <= 2 && <span className={`zc-mark zc-stamp${lvl === 2 ? " zc-stencil" : ""}`}>{lvl === 2 ? "Rare" : o.tier.label}</span>}
      {lvl >= 3 && (
        <span className="zc-mark zc-tag">
          {o.tier.label}
          <i style={{ left: "18%", "--h": "1.6em" } as CSSProperties} /><i style={{ left: "47%", "--h": "2.4em" } as CSSProperties} /><i style={{ left: "76%", "--h": "1.1em" } as CSSProperties} />
        </span>
      )}
      {o.isNew && <span className="zc-new">new !</span>}
    </figure>
  );
}

/** The top rarity turns the copy into a poster: the spread floods with the spot colour and the photo is pasted on it. */
function Poster({ o, spot, onClose }: { o: Opening; spot: string; onClose: () => void }) {
  return (
    <div className="zc-poster" style={{ "--spot": spot, "--tc": o.tier.color } as CSSProperties} role="dialog" aria-modal="true" aria-label={`${o.tier.label} : ${o.photo.title}`}>
      <div className="zc-poster-sheet">
        <p className="zc-poster-kicker">Édition spéciale</p>
        <Ransom as="h2" className="zc-poster-title" text={`${o.tier.label} !!!`} />
        <figure className="zc-poster-photo">
          <Media className="zc-img" src={o.photo.imageUrl} kind={o.photo.kind} alt={o.photo.title} />
          <Halftone className="zc-black" src={o.photo.imageUrl} kind={o.photo.kind} cell={8} />
          <Tape className="t1" /><Tape className="t2" />
        </figure>
        <p className="zc-poster-cap">n°{no(o.photo.number)}, {o.photo.title}</p>
        <span className="zc-poster-tag" aria-hidden="true">{o.tier.label}</span>
        <button className="z-btn z-btn-ink" onClick={onClose} autoFocus>Décoller l&apos;affiche</button>
      </div>
    </div>
  );
}
