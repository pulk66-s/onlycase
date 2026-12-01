"use client";

import { useEffect, useRef, useState } from "react";
import { api, randomClientSeed, type Opening, type OpenResult } from "../types";
import { frameNo, Media } from "../lab/shared";
import { Tape } from "./parts";
import { counter, type Job } from "./shared";
import { creditedOr } from "@/lib/draw/duplicates";

/**
 * insert: the tape goes in · play: blue screen while the draw comes back · warning: the rare-tape card (level 3+)
 * · track: tracking noise, the picture locks in · still: the freeze frame · ff: a box set fast-forwarded · index: the ten stills side by side.
 */
type Phase = "insert" | "play" | "warning" | "track" | "still" | "ff" | "index" | "error";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DECK: Record<Phase, string> = { insert: "LOAD", play: "PLAY ▶", warning: "PLAY ▶", track: "TRACK", still: "PAUSE ‖", ff: "FF ▶▶", index: "INDEX", error: "EJECT" };
const STARS = ["", "★", "★★", "★★★", "★★★★"];

export function Vcr({ job, onClose, onAgain, onShelf }: { job: Job; onClose: () => void; onAgain: () => void; onShelf: () => void }) {
  const [phase, setPhase] = useState<Phase>("insert");
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [zoom, setZoom] = useState<Opening | null>(null);
  const [time, setTime] = useState(0);
  const skip = useRef(false);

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
    const k = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.25 : 1;
    (async () => {
      await wait(1150 * k); if (!alive) return;
      setPhase("play");
      const [r] = await Promise.all([drawn, wait(1700 * k)]);
      if (!alive) return;
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setRes(r);
      const top = Math.max(...r.openings.map((o) => o.tier.level));
      if (top >= 3) { setPhase("warning"); await wait(2600 * k); if (!alive) return; }
      if (r.openings.length === 1) {
        setPhase("track");
        await wait(1400 * k); if (!alive) return;
        setPhase("still");
        return;
      }
      setPhase("ff");
      for (let i = 0; i < r.openings.length; i++) {
        if (skip.current) break;
        setFrame(i);
        await wait(720 * k); if (!alive) return;
      }
      setPhase("index");
    })().catch((e: Error) => { if (alive) { setErr(e.message); setPhase("error"); } });
    return () => { alive = false; };
  }, [job]);

  // The tape counter runs while the tape moves (sixteen times faster on fast-forward).
  useEffect(() => {
    if (phase !== "play" && phase !== "track" && phase !== "ff" && phase !== "warning") return;
    const step = phase === "ff" ? 1.6 : 0.1;
    const t = setInterval(() => setTime((x) => x + step), 100);
    return () => clearInterval(t);
  }, [phase]);

  const settled = phase === "still" || phase === "index" || phase === "error";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (zoom) setZoom(null); else if (settled) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settled, zoom, onClose]);

  const best = res ? res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]) : null;
  const top = best?.tier.level ?? 0;
  const shown = res ? (phase === "ff" ? res.openings[frame] : res.openings[0]) : null;
  const tapeLabel = job.quantity === 10 ? `${job.seriesTitle} · coffret 10` : job.seriesTitle;

  return (
    <div className={`vc-room is-${phase} top-${top}`} role="dialog" aria-modal="true" aria-label="Magnétoscope" style={{ "--tc": best?.tier.color ?? "#fff" } as React.CSSProperties}>
      <p className="vc-room-status" aria-live="polite">
        {phase === "insert" && "Insertion de la cassette"}
        {phase === "play" && "Lecture"}
        {phase === "warning" && "Avertissement : photo rare"}
        {phase === "still" && shown && `${shown.photo.title}, ${shown.tier.label}${shown.isNew ? ", nouvelle" : ", double"}`}
        {phase === "index" && res && `${res.openings.length} photos, meilleure : ${best?.tier.label}`}
        {phase === "error" && err}
      </p>

      <div className="vc-set">
        <div className="vc-crt">
          <div className="vc-crt-screen">
            {(phase === "play" || phase === "error") && (
              <div className="vc-blue">
                <span className="vc-osd vc-osd-tl">{phase === "error" ? "ERREUR" : "LECTURE ▶"}</span>
                <span className="vc-osd vc-osd-tr">{counter(time)}</span>
                {phase === "error" && <p className="vc-blue-msg">{err}</p>}
                {phase === "play" && <span className="vc-osd vc-osd-bl">{job.kind === "craft" ? "LOCATION OFFERTE" : job.quantity === 10 ? "COFFRET 10" : "CASSETTE 1"}</span>}
              </div>
            )}

            {phase === "warning" && best && (
              <div className="vc-warning">
                <p className="vc-warning-head">Avertissement</p>
                <div className="vc-warning-box">
                  <p><b>Photo rare</b></p>
                  <p>Cette cassette contient une photo de rareté <b style={{ color: best.tier.color }}>{best.tier.label}</b>.</p>
                  <p>Toute reproduction de cette émotion est vivement encouragée.</p>
                </div>
              </div>
            )}

            {(phase === "track" || phase === "still") && shown && (
              <div className={`vc-picture lvl-${shown.tier.level}`} style={{ "--tc": shown.tier.color } as React.CSSProperties}>
                <Media className="vc-picture-img" src={shown.photo.imageUrl} kind={shown.photo.kind} alt={shown.photo.title} />
                {phase === "still" && <Osd o={shown} />}
                {phase === "still" && shown.tier.level >= 4 && <span className="vc-macro" aria-hidden="true" />}
              </div>
            )}

            {phase === "ff" && shown && (
              <div className="vc-picture vc-ffing" key={frame} style={{ "--tc": shown.tier.color } as React.CSSProperties}>
                <Media className="vc-picture-img" src={shown.photo.imageUrl} kind={shown.photo.kind} alt="" />
                <span className="vc-osd vc-osd-tl">▶▶ ×16</span>
                <span className="vc-osd vc-osd-tr">{counter(time)}</span>
                <span className="vc-osd vc-osd-bl">K7 {frameNo(frame + 1)}/{frameNo(res!.openings.length)}</span>
                <span className="vc-osd vc-osd-br" style={{ color: shown.tier.color }}>{shown.tier.label}</span>
                <span className="vc-ffbars" aria-hidden="true" />
              </div>
            )}

            {phase === "index" && res && (
              <div className="vc-index">
                {top >= 4 && <span className="vc-macro" aria-hidden="true" />}
                <span className="vc-osd vc-osd-tl">INDEX · {res.openings.length} K7</span>
                <ol>
                  {res.openings.map((o, i) => (
                    <li key={o.index} style={{ "--tc": o.tier.color, "--d": `${i * 70}ms` } as React.CSSProperties} className={`lvl-${o.tier.level}`}>
                      <button type="button" onClick={() => setZoom(o)} aria-label={`${o.photo.title}, ${o.tier.label}`}>
                        <Media src={o.photo.imageUrl} kind={o.photo.kind} alt="" />
                        <span className="vc-index-tier">{STARS[o.tier.level]} {o.tier.label}</span>
                        <span className="vc-index-no">{o.isNew ? "NEW" : creditedOr(o, (n) => `+${n}`, "DBL")}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {(phase === "track" || phase === "ff") && <Noise strong={phase === "track"} />}
            {phase === "insert" && <span className="vc-crt-off" aria-hidden="true" />}
            <span className="vc-scan" aria-hidden="true" />
            <span className="vc-glass" aria-hidden="true" />
          </div>
          <div className="vc-crt-chin"><span>Télévision couleur</span><i className={phase === "insert" ? "" : "on"} /></div>
        </div>

        <div className="vc-deck">
          <div className="vc-deck-slot">
            <Tape label={tapeLabel} className={phase === "insert" ? "vc-tape-in" : "vc-tape-gone"} />
            <span className="vc-deck-flap" />
          </div>
          <div className="vc-deck-panel">
            <span className="vc-vfd">{DECK[phase]}<em>{counter(time)}</em></span>
            <span className="vc-deck-brand">HQ · 4 têtes</span>
            <span className="vc-deck-keys" aria-hidden="true"><i /><i /><i /><i /><i /></span>
          </div>
        </div>
      </div>

      {phase === "ff" && (
        <button type="button" className="vc-btn vc-skip" onClick={() => { skip.current = true; }}>Passer ⏭</button>
      )}

      {(phase === "still" || phase === "index") && res && (
        <div className="vc-after">
          {phase === "still" && shown && (
            <p className="vc-after-line">
              <b style={{ color: shown.tier.color }}>{shown.tier.label}</b> · N° {frameNo(shown.photo.number)} {shown.photo.title} · {shown.isNew ? "Nouvelle sur l'étagère" : creditedOr(shown, (n) => `Double, +${n} éclats`, "Double")}
            </p>
          )}
          {res.seriesCompleted && <p className="vc-after-complete">Série complète : toute l&apos;étagère est remplie</p>}
          <div className="vc-after-actions">
            <button className="vc-btn vc-btn-hot" onClick={onAgain}>{job.kind === "craft" ? "Encore une offerte" : job.quantity === 10 ? "Un autre coffret" : "Rembobiner et relouer"}</button>
            <button className="vc-btn" onClick={onShelf}>Voir l&apos;étagère</button>
            <button className="vc-btn" onClick={onClose}>Éjecter ⏏</button>
          </div>
        </div>
      )}
      {phase === "error" && (
        <div className="vc-after"><div className="vc-after-actions"><button className="vc-btn" onClick={onClose}>Éjecter ⏏</button></div></div>
      )}

      {zoom && (
        <button type="button" className="vc-zoom" onClick={() => setZoom(null)} aria-label="Fermer">
          <span className="vc-zoom-tv">
            <span className={`vc-picture lvl-${zoom.tier.level}`} style={{ "--tc": zoom.tier.color } as React.CSSProperties}>
              <Media className="vc-picture-img" src={zoom.photo.imageUrl} kind={zoom.photo.kind} alt={zoom.photo.title} />
              <Osd o={zoom} />
            </span>
            <span className="vc-scan" aria-hidden="true" />
          </span>
        </button>
      )}
    </div>
  );
}

/** The VCR's on-screen display over a paused picture; it gets louder with the rarity. */
function Osd({ o }: { o: Opening }) {
  return (
    <>
      <span className="vc-osd vc-osd-tl">PAUSE ‖</span>
      <span className="vc-osd vc-osd-tr">N° {frameNo(o.photo.number)}</span>
      <span className="vc-osd vc-osd-bl">{o.photo.title}<br />{o.isNew ? "NOUVELLE" : creditedOr(o, (n) => `DOUBLE +${n}`, "DOUBLE")}</span>
      <span className="vc-osd vc-osd-br vc-osd-tier">{STARS[o.tier.level] && <em>{STARS[o.tier.level]}</em>}{o.tier.label}</span>
    </>
  );
}

/** Snow and rolling tracking bars, drawn small on a canvas and scaled up. */
function Noise({ strong }: { strong: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current, ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const img = ctx.createImageData(c.width, c.height);
    let raf = 0, last = 0, roll = 0;
    const draw = (t: number) => {
      if (t - last > 40) {
        last = t; roll = (roll + 3) % c.height;
        for (let y = 0; y < c.height; y++) {
          const band = Math.abs(y - roll) < 8 || Math.abs(y - ((roll + 41) % c.height)) < 3;
          for (let x = 0; x < c.width; x++) {
            const i = (y * c.width + x) * 4;
            const v = band ? 200 + Math.random() * 55 : Math.random() * 255;
            img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
            img.data[i + 3] = band ? 210 : (strong ? 120 : 60) * Math.random();
          }
        }
        ctx.putImageData(img, 0, 0);
      }
      if (!still) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [strong]);
  return <canvas ref={ref} className="vc-noise" width={160} height={120} aria-hidden="true" />;
}
