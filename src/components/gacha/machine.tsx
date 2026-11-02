"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import { useEffect, useRef, useState } from "react";
import { eur } from "../lab/shared";

/** Same slug, same machine: body colour and the pile of capsules are drawn from a seed. */
export function seeded(s: string) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

/** Painted steel of the machines, one per slug. */
const BODIES = ["#d8232a", "#1f5fbf", "#f2c200", "#f4efe4", "#1d9a6c", "#e9579a", "#ff7a1a"];
const INK: Record<string, string> = { "#f2c200": "#1a1a1a", "#f4efe4": "#1a1a1a", "#ff7a1a": "#1a1a1a" };
export const bodyOf = (slug: string) => {
  const b = BODIES[Math.floor(seeded(slug)() * BODIES.length)];
  return { body: b, ink: INK[b] ?? "#fff" };
};

type Capsule = { x: number; y: number; r: number; c: string };

/** A pile of capsules settled at the bottom of the dome, coloured in the proportions of the line-up. */
function pile(slug: string, colors: string[]): Capsule[] {
  const rnd = seeded(`${slug}:pile`);
  const out: Capsule[] = [];
  const rows = [6, 6, 5, 5, 4];
  rows.forEach((n, row) => {
    for (let i = 0; i < n; i++) {
      const x = 9 + ((i + 0.5 + (row % 2) * 0.45) / (rows[0] + 0.4)) * 82 + (rnd() - 0.5) * 5;
      out.push({ x, y: 100 - 12 - row * 15 + (rnd() - 0.5) * 5, r: Math.round(rnd() * 360), c: colors[Math.floor(rnd() * colors.length)] ?? "#bbb" });
    }
  });
  return out;
}

export type MachineFace = {
  slug: string; title: string; creator: string; price: number; coverUrl: string | null; total: number;
  /** One entry per photo of the line-up: the capsules come in these colours, in these proportions. */
  colors: string[];
};

/**
 * A capsule machine: header plate, acrylic dome full of capsules, the printed display card, the price sticker,
 * the coin slot, the crank and the take-out port. Sized in em: set font-size on .mc to scale it.
 */
export function Machine({ m, state = "idle", crank, coin }: {
  m: MachineFace;
  state?: "idle" | "armed" | "turning" | "rumble";
  crank?: React.ReactNode;
  coin?: React.ReactNode;
}) {
  const { body, ink } = bodyOf(m.slug);
  const caps = pile(m.slug, m.colors);
  return (
    <div className={`mc is-${state}`} style={{ "--body": body, "--ink": ink } as React.CSSProperties}>
      <div className="mc-cap">
        <span className="mc-plate">ガチャ</span>
        <span className="mc-cap-n">{m.total}<small>種</small></span>
      </div>
      <div className="mc-dome" aria-hidden="true">
        <div className="mc-window">
          {caps.map((c, i) => (
            <i key={i} className="cap" style={{ left: `${c.x}%`, top: `${c.y}%`, "--r": `${c.r}deg`, "--c": c.c, "--d": `${(i % 7) * 37}ms` } as React.CSSProperties} />
          ))}
        </div>
        <span className="mc-glare" />
      </div>
      <div className="mc-card">
        <div className="mc-card-img">{m.coverUrl ? <img src={m.coverUrl} alt="" loading="lazy" draggable={false} /> : null}</div>
        <div className="mc-card-txt">
          <b>{m.title}</b>
          <span>{m.creator}</span>
          <em>全{m.total}種</em>
        </div>
      </div>
      <div className="mc-panel">
        <div className="mc-price"><small>1回</small><b>{eur(m.price).replace(/\s?€/, "")}</b><small>€</small></div>
        <div className="mc-slot">{coin}<span className="mc-slot-hole" /><small>COIN</small></div>
        <div className="mc-crank-wrap">{crank ?? <span className="mc-crank" style={{ "--a": "0deg" } as React.CSSProperties}><span className="mc-handle" /></span>}</div>
        <div className="mc-port"><span>取出口</span></div>
      </div>
      <div className="mc-feet" aria-hidden="true"><i /><i /></div>
    </div>
  );
}

/* ---------- The crank ---------- */

let audio: AudioContext | null = null;
/** A short ratchet click (the pawl on the gear); silent where Web Audio is not available. */
export function click(freq = 1800, len = 0.03, gain = 0.18) {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = "square"; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq / 4, t + len);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len + 0.01);
  } catch { /* no sound, no problem */ }
}

const NOTCH = 45;

/**
 * The crank: drag it round clockwise (a ratchet stops it going back), or press → / Space eight times, or use the "Tourner" button.
 * Calls onTurned once a full turn is done.
 */
export function Crank({ armed, onTurned }: { armed: boolean; onTurned: () => void }) {
  const el = useRef<HTMLButtonElement>(null);
  const [angle, setAngle] = useState(0);
  const last = useRef<number | null>(null);
  const done = useRef(false);
  const total = useRef(0);

  useEffect(() => { if (!armed) { total.current = 0; done.current = false; queueMicrotask(() => setAngle(0)); } }, [armed]);

  const advance = (delta: number) => {
    if (!armed || done.current || delta <= 0) return;
    const before = Math.floor(total.current / NOTCH);
    total.current = Math.min(360, total.current + delta);
    const after = Math.floor(total.current / NOTCH);
    if (after > before) { click(after === 8 ? 900 : 1800); navigator.vibrate?.(6); }
    setAngle(total.current);
    if (total.current >= 360) { done.current = true; onTurned(); }
  };

  const at = (e: React.PointerEvent) => {
    const b = el.current!.getBoundingClientRect();
    return (Math.atan2(e.clientY - (b.top + b.height / 2), e.clientX - (b.left + b.width / 2)) * 180) / Math.PI;
  };
  const down = (e: React.PointerEvent) => {
    if (!armed) return;
    el.current!.setPointerCapture(e.pointerId);
    last.current = at(e);
  };
  const move = (e: React.PointerEvent) => {
    if (last.current === null) return;
    const a = at(e);
    let d = a - last.current;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    last.current = a;
    advance(d);
  };
  const up = () => { last.current = null; };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === " " || e.key === "Enter") { e.preventDefault(); advance(NOTCH); }
  };
  /** Turns it by itself, for whoever cannot drag. */
  const auto = () => {
    let prev = performance.now();
    const step = (t: number) => {
      advance(((t - prev) / 900) * 360);
      prev = t;
      if (!done.current) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  return (
    <>
      <button
        ref={el}
        type="button"
        className={`mc-crank${armed ? " is-armed" : ""}`}
        style={{ "--a": `${angle}deg` } as React.CSSProperties}
        disabled={!armed}
        aria-label={armed ? `Manivelle, ${Math.round(angle / 3.6)} % du tour. Flèche droite ou Espace pour tourner.` : "Manivelle, insérez d'abord une pièce"}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onKeyDown={key}
      >
        <span className="mc-handle" />
        <span className="mc-hub" />
      </button>
      {armed && <button type="button" className="mc-auto" onClick={auto}>Tourner</button>}
    </>
  );
}
