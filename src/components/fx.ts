/** Opening effects: sounds (Web Audio, no files), particles (canvas) and vibrations. */
import type { ParticleLayer, ParticleShape, SoundLayer } from "@/lib/opening-fx";

export const RARITY_COLORS = {
  COMMON: "#9aa5b1", UNCOMMON: "#22c55e", RARE: "#3b82f6", EPIC: "#a855f7", LEGENDARY: "#f5b301",
} as const;

/** Touch devices (phones, tablets): fewer particles, a lower-resolution canvas, no per-frame filter animations. */
export const isLite = () => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;

export const vibrate = (p: number | number[]) => {
  try { navigator.vibrate?.(p); } catch { /* not supported */ }
};

/* ---------- Audio ---------- */
let AC: AudioContext | null = null;
let NB: AudioBuffer | null = null;
let BUS: GainNode | null = null;
let enabled = true;
export const setSoundEnabled = (v: boolean) => { enabled = v; };

function ac(): AudioContext | null {
  try {
    if (!AC) {
      const C = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!C) return null;
      AC = new C();
      // The reverb's impulse (~160k samples) is computed once per context: done now, in idle time (the opening's request is
      // in flight), rather than by the first sound, which plays right when the pack is ready and would drop frames there.
      const ctx = AC;
      const warm = () => { if (enabled) bus(ctx); };
      if (typeof requestIdleCallback === "function") requestIdleCallback(warm, { timeout: 500 }); else setTimeout(warm, 0);
    }
    if (AC.state === "suspended") void AC.resume();
    return AC;
  } catch { return null; }
}
/** Call from a user gesture (click) to unlock audio on mobile. */
export const unlockAudio = () => { ac(); };

/** Master bus: gentle compressor + a short, soft reverb so every sound sits in a small warm room instead of being dry and sharp. */
function bus(a: AudioContext): AudioNode {
  if (BUS && BUS.context === a) return BUS;
  const input = a.createGain(), comp = a.createDynamicsCompressor(), tone = a.createBiquadFilter();
  tone.type = "lowpass"; tone.frequency.value = 7500; tone.Q.value = 0.4;
  comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.005; comp.release.value = 0.25;
  const len = Math.floor(a.sampleRate * 1.7), ir = a.createBuffer(2, len, a.sampleRate);
  const decay = new Float32Array(len);
  for (let i = 0; i < len; i++) decay[i] = (1 - i / len) ** 3.2;
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * decay[i];
  }
  const verb = a.createConvolver(), wet = a.createGain(), dry = a.createGain();
  verb.buffer = ir; wet.gain.value = 0.28; dry.gain.value = 0.9;
  input.connect(dry); input.connect(verb); verb.connect(wet);
  dry.connect(tone); wet.connect(tone); tone.connect(comp); comp.connect(a.destination);
  BUS = input;
  return input;
}

/** Soft attack, long exponential tail. */
function env(g: GainNode, t: number, vol: number, dur: number, attack = 0.012) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}
function tone(f: number, dur = 0.3, type: OscillatorType = "sine", vol = 0.15, when = 0, attack = 0.012) {
  if (!enabled) return;
  const a = ac(); if (!a) return;
  const t = a.currentTime + when, o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t); env(g, t, vol, dur, attack);
  o.connect(g); g.connect(bus(a)); o.start(t); o.stop(t + dur + 0.05);
}
/** Glass / music-box bell: a sine plus a quiet inharmonic partial and an octave, with a long fade. */
function bell(f: number, dur = 1.2, vol = 0.12, when = 0) {
  tone(f, dur, "sine", vol, when, 0.006);
  tone(f * 2.01, dur * 0.55, "sine", vol * 0.28, when, 0.006);
  tone(f * 3.97, dur * 0.25, "sine", vol * 0.08, when, 0.004);
}
function noise(dur = 0.3, vol = 0.3, freq = 1000, type: BiquadFilterType = "lowpass", when = 0, attack = 0.012, q = 0.7) {
  if (!enabled) return;
  const a = ac(); if (!a) return;
  if (!NB) {
    NB = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = NB.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = a.currentTime + when, s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
  s.buffer = NB; s.loop = true; f.type = type; f.frequency.value = freq; f.Q.value = q; env(g, t, vol, dur, attack);
  s.connect(f); f.connect(g); g.connect(bus(a)); s.start(t); s.stop(t + dur + 0.05);
}

/** Pentatonic scale (C major): any combination of these notes sounds consonant. */
const N = { C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5, D6: 1174.66, E6: 1318.5, G6: 1567.98, A6: 1760 };

export const sfx = {
  /** Low, soft purr that grows (the case/pack "warming up"). */
  rumble(d: number) {
    if (!enabled) return;
    const a = ac(); if (!a) return;
    const t = a.currentTime, o = a.createOscillator(), f = a.createBiquadFilter(), g = a.createGain();
    o.type = "triangle"; o.frequency.setValueAtTime(55, t); o.frequency.exponentialRampToValueAtTime(110, t + d);
    f.type = "lowpass"; f.frequency.setValueAtTime(160, t); f.frequency.linearRampToValueAtTime(420, t + d);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + d * 0.85); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.1);
    o.connect(f); f.connect(g); g.connect(bus(a)); o.start(t); o.stop(t + d + 0.15);
  },
  /** One chime per rarity level reached while charging: the higher, the fuller (single bell -> shimmering chord). */
  tier(i: number) {
    const chords = [[N.C5], [N.C5, N.E5], [N.C5, N.E5, N.G5], [N.E5, N.G5, N.C6, N.E6], [N.C5, N.G5, N.C6, N.E6, N.G6]];
    chords[Math.min(i, 4)].forEach((f, k) => bell(f, 1 + i * 0.25, 0.1 - i * 0.008, k * 0.07));
    if (i >= 3) noise(0.9, 0.025, 7000, "highpass", 0.05, 0.2);
  },
  /** Reveal "poof": a soft airy whoosh + a warm low note, scaled by rarity. */
  pop(r: number) { noise(0.5 + r * 0.12, 0.12 + r * 0.02, 900 + r * 500, "bandpass", 0, 0.05, 0.8); tone(98, 0.55, "sine", 0.2, 0, 0.02); },
  legend() {
    [N.C5, N.E5, N.G5, N.C6, N.E6, N.G6, N.A6].forEach((f, i) => bell(f, 1.6, 0.1, i * 0.09));
    [N.C5, N.G5, N.E6].forEach((f) => tone(f, 2.6, "sine", 0.045, 0.6, 0.25));
    noise(1.8, 0.03, 6000, "highpass", 0.4, 0.4);
  },
  /** Riser: smooth sine sweep with a faint airy bed. */
  charge(d: number, level: number) {
    if (!enabled) return;
    const a = ac(); if (!a) return;
    const t = a.currentTime, o = a.createOscillator(), g = a.createGain();
    o.type = "sine"; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(660 + level * 220, t + d);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05 + level * 0.01, t + d * 0.95); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.08);
    o.connect(g); g.connect(bus(a)); o.start(t); o.stop(t + d + 0.15);
    noise(d, 0.025 + level * 0.006, 1800, "bandpass", 0, d * 0.5, 0.6);
  },
  /** Heartbeat, used in the dark before a legendary. */
  thump() { tone(72, 0.26, "sine", 0.28, 0, 0.02); tone(50, 0.34, "sine", 0.2, 0.01, 0.02); },
  /** Low swell at the moment the pack bursts. */
  boom(r: number) { tone(110, 0.9 + r * 0.2, "sine", 0.18 + r * 0.02, 0, 0.03); tone(55, 1.1 + r * 0.2, "sine", 0.16, 0, 0.03); },
  sparkle() {
    const ns = [N.G6, N.E6, N.A6, N.D6, N.C6];
    for (let i = 0; i < 4; i++) bell(ns[Math.floor(Math.random() * ns.length)] * (Math.random() < 0.3 ? 2 : 1), 0.7, 0.04, i * 0.06);
  },
  flip() { noise(0.14, 0.07, 2200, "lowpass", 0, 0.03); bell(N.G6, 0.35, 0.03, 0.02); },
  tick() { tone(1250, 0.05, "sine", 0.03, 0, 0.003); },
  ding() { bell(N.E6, 0.9, 0.09); bell(N.A6, 1.0, 0.07, 0.09); },
  /** Two soft rising notes while the lock glows, just before the lid goes. */
  unlock() { bell(N.G5, 0.6, 0.06); bell(N.C6, 0.9, 0.07, 0.11); },
  latch() { tone(95, 0.3, "sine", 0.22, 0, 0.004); tone(2300, 0.05, "triangle", 0.05, 0, 0.002); noise(0.05, 0.07, 3500, "bandpass", 0, 0.002, 2); },
  /** Lid whoosh: air that sweeps upward in pitch, like something big lifting off. */
  whoosh(when = 0, d = 0.55, vol = 0.1) {
    if (!enabled) return;
    const a = ac(); if (!a) return;
    if (!NB) noise(0.01, 0.0001);
    if (!NB) return;
    const t = a.currentTime + when, s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    s.buffer = NB; s.loop = true; f.type = "bandpass"; f.Q.value = 0.9;
    f.frequency.setValueAtTime(350, t); f.frequency.exponentialRampToValueAtTime(4200, t + d);
    env(g, t, vol, d + 0.15, d * 0.6);
    s.connect(f); f.connect(g); g.connect(bus(a)); s.start(t); s.stop(t + d + 0.2);
  },
  /** The case opens: lock clunk, lid whoosh, a rising harp-like glissando as the cards fly out, then a warm bloom. */
  crateOpen(r: number) {
    sfx.latch();
    sfx.whoosh(0.1, 0.5, 0.11);
    const run = [N.C5, N.D5, N.E5, N.G5, N.A5, N.C6, N.D6, N.E6, N.G6, N.A6];
    run.forEach((f, i) => bell(f, 0.9 + i * 0.05, 0.05 + i * 0.002, 0.28 + i * 0.065));
    [N.C5, N.G5, N.E6].forEach((f) => tone(f, 2, "sine", 0.05, 0.7, 0.25));
    tone(131, 1.4, "sine", 0.12, 0.7, 0.1);
    if (r >= 3) { sfx.whoosh(0.7, 0.8, 0.05); [N.G5, N.C6, N.E6, N.G6].forEach((f) => tone(f, 2.4, "sine", 0.035, 0.9, 0.3)); }
  },
  complete() {
    [N.E5, N.G5, N.C6, N.E6].forEach((f, i) => bell(f, 1.5, 0.1, i * 0.12));
    [N.C5, N.G5, N.C6].forEach((f) => tone(f, 2.2, "sine", 0.04, 0.5, 0.2));
  },
};

/**
 * Plays a sound designed by a creator (src/lib/opening-fx.ts): each layer is a synth voice whose notes are
 * semitones from C5, played together or as an arpeggio, with its own envelope, pitch glide and filter.
 */
export function playSound(layers: readonly SoundLayer[]) {
  if (!enabled) return;
  const a = ac(); if (!a) return;
  for (const l of layers) {
    l.notes.forEach((n, i) => {
      const when = l.delayMs / 1000 + (i * l.stepMs) / 1000, f = 523.25 * 2 ** (n / 12);
      const vol = l.volume * 0.3; // a full-volume layer sits at the level of the loudest platform sounds
      if (vol <= 0) return;
      if (l.wave === "noise") { noise(l.duration, vol, Math.min(16000, l.filter * 2 ** (n / 12)), "bandpass", when, l.attack, 0.9); return; }
      const t = a.currentTime + when, o = a.createOscillator(), flt = a.createBiquadFilter(), g = a.createGain();
      o.type = l.wave; o.frequency.setValueAtTime(f, t);
      if (l.glide) o.frequency.exponentialRampToValueAtTime(Math.max(20, f * 2 ** (l.glide / 12)), t + l.duration);
      flt.type = "lowpass"; flt.frequency.value = l.filter; flt.Q.value = 0.7;
      env(g, t, vol, l.duration, Math.min(l.attack, l.duration * 0.9));
      o.connect(flt); flt.connect(g); g.connect(bus(a)); o.start(t); o.stop(t + l.duration + 0.05);
    });
  }
}

/* ---------- Particles ---------- */
type Part = {
  kind: "spark" | "conf" | "ring"; x: number; y: number; vx: number; vy: number; g: number; drag: number;
  life: number; decay: number; size: number; color: string; rot?: number; vr?: number;
  /** Creator-chosen shape (dot when absent). */
  shape?: ParticleShape; emoji?: string;
};

function star(ctx: CanvasRenderingContext2D, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5 - Math.PI / 2, k = i % 2 ? r * 0.45 : r;
    ctx.lineTo(Math.cos(a) * k, Math.sin(a) * k);
  }
  ctx.closePath(); ctx.fill();
}
function heart(ctx: CanvasRenderingContext2D, r: number) {
  ctx.beginPath();
  ctx.moveTo(0, r * 0.9);
  ctx.bezierCurveTo(-r * 1.6, -r * 0.2, -r * 0.6, -r * 1.3, 0, -r * 0.45);
  ctx.bezierCurveTo(r * 0.6, -r * 1.3, r * 1.6, -r * 0.2, 0, r * 0.9);
  ctx.fill();
}
/** Draws a shaped particle centred on the origin (the caller has translated/rotated the context). */
function shapeAt(ctx: CanvasRenderingContext2D, p: Part, r: number) {
  if (p.shape === "emoji" && p.emoji) { ctx.font = `${Math.round(r * 2.4)}px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(p.emoji, 0, 0); }
  else if (p.shape === "star") star(ctx, r * 1.3);
  else if (p.shape === "heart") heart(ctx, r);
  else if (p.shape === "square") ctx.fillRect(-r * 0.8, -r * 0.8, r * 1.6, r * 1.6);
  else { ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill(); }
}
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export function createParticles(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  let parts: Part[] = [];
  let raf = 0;
  let w = 0, h = 0, dpr = 1;
  const lite = isLite();
  /** Particle budget: phones get under half the particles, which is where most of the frame time goes. */
  const cnt = (n: number) => (lite ? Math.max(1, Math.round(n * 0.45)) : n);
  /** Shape/size applied by `emit` to the particles pushed while it runs. */
  let style: { shape: ParticleShape; emoji?: string; size: number } | null = null;
  const push = (p: Part) => {
    if (style) { p.size *= style.size; if (style.shape !== "dot") { p.shape = style.shape; p.emoji = style.emoji; p.vr ??= rnd(-0.2, 0.2); } }
    parts.push(p);
  };

  function resize() {
    // a 3x canvas is 9x the pixels to clear and fill every frame: soft glowing dots don't need it
    dpr = Math.min(window.devicePixelRatio || 1, lite ? 1.5 : 2);
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  /** Places the origin at (x, y) rotated by `r`, without the cost of save()/restore(). */
  const place = (x: number, y: number, r: number) => {
    const c = Math.cos(r) * dpr, sn = Math.sin(r) * dpr;
    ctx.setTransform(c, sn, -sn, c, x * dpr, y * dpr);
  };
  let op: GlobalCompositeOperation = "source-over";
  const blend = (o: GlobalCompositeOperation) => { if (o !== op) { ctx.globalCompositeOperation = o; op = o; } };
  function loop() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    parts = parts.filter((p) => p.life > 0 && p.y < h + 60);
    for (const p of parts) {
      p.vx *= p.drag; p.vy = p.vy * p.drag + p.g; p.x += p.vx; p.y += p.vy; p.life -= p.decay;
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
      if (p.kind === "ring") {
        p.size += p.vr ?? 0; p.vr = (p.vr ?? 0) * 0.965;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        blend("lighter"); ctx.strokeStyle = p.color; ctx.lineWidth = 2 + 10 * Math.max(0, p.life);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, 7); ctx.stroke();
      } else if (p.kind === "conf") {
        p.rot = (p.rot ?? 0) + (p.vr ?? 0);
        blend("source-over"); place(p.x, p.y, p.rot);
        ctx.fillStyle = p.color;
        if (p.shape && p.shape !== "dot") shapeAt(ctx, p, p.size / 2);
        else ctx.fillRect(-p.size / 2, -p.size / 4, p.size, (p.size / 2) * Math.abs(Math.cos(p.rot * 2)) + 1);
      } else if (p.shape && p.shape !== "dot") {
        // shaped sparks keep their silhouette (no additive blending, which would wash emoji out)
        p.rot = (p.rot ?? 0) + (p.vr ?? 0) * 0.3;
        blend("source-over"); place(p.x, p.y, p.rot ?? 0);
        ctx.fillStyle = p.color; shapeAt(ctx, p, p.size * (0.5 + p.life * 0.5) * 1.4);
      } else {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        blend("lighter"); ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.4 + p.life * 0.6), 0, 7); ctx.fill();
      }
    }
    blend("source-over");
    ctx.globalAlpha = 1;
    raf = parts.length ? requestAnimationFrame(loop) : 0;
  }
  let gone = false;
  const start = () => { if (!raf && !gone) raf = requestAnimationFrame(loop); };
  resize();
  window.addEventListener("resize", resize);

  const api = {
    burst(x: number, y: number, color: string, n: number, speed = 5) {
      n = cnt(n);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random());
        push({ kind: "spark", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 0.06, drag: 0.965, life: 1, decay: 0.012 + Math.random() * 0.02, size: 2 + Math.random() * 3, color });
      }
      start();
    },
    /** Expanding shockwave ring. */
    ring(x: number, y: number, color: string, speed = 14) {
      push({ kind: "ring", x, y, vx: 0, vy: 0, g: 0, drag: 1, life: 1, decay: 0.022, size: 8, vr: speed, color });
      start();
    },
    /** Sparks sucked into the point (x, y): the pack "charging". */
    implode(x: number, y: number, color: string, n: number, radius = 300, frames = 40) {
      n = cnt(n);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, r = radius * (0.5 + Math.random() * 0.7), dx = Math.cos(a) * r, dy = Math.sin(a) * r;
        push({ kind: "spark", x: x + dx, y: y + dy, vx: -dx / frames, vy: -dy / frames, g: 0, drag: 1, life: 1, decay: 1 / frames, size: 2.5 + Math.random() * 3, color });
      }
      start();
    },
    /** Upward jet of sparks (falls back down with gravity). */
    fountain(x: number, y: number, colors: string[], n: number, power = 13) {
      n = cnt(n);
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + rnd(-0.55, 0.55), v = power * (0.45 + Math.random() * 0.7);
        push({ kind: "spark", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 0.22, drag: 0.985, life: 1.3, decay: 0.008 + Math.random() * 0.008, size: 2 + Math.random() * 3.5, color: colors[i % colors.length] });
      }
      start();
    },
    /** Embers drifting up from the bottom of the screen. */
    embers(colors: string[], n: number) {
      n = cnt(n);
      for (let i = 0; i < n; i++) {
        push({ kind: "spark", x: Math.random() * w, y: h + 10, vx: rnd(-0.6, 0.6), vy: rnd(-4.5, -1.5), g: -0.01, drag: 0.995, life: 1.4, decay: 0.004 + Math.random() * 0.004, size: 2 + Math.random() * 3, color: colors[i % colors.length] });
      }
      start();
    },
    confetti(colors: string[], n: number) {
      n = cnt(n);
      for (let i = 0; i < n; i++) {
        push({ kind: "conf", x: Math.random() * w, y: -20 - Math.random() * h * 0.5, vx: rnd(-2, 2), vy: rnd(2, 5), g: 0.04, drag: 0.99, life: 1.6, decay: 0.003 + Math.random() * 0.003, size: 7 + Math.random() * 6, rot: Math.random() * 6, vr: rnd(-0.2, 0.2), color: colors[i % colors.length] });
      }
      start();
    },
    /** Particles falling from the top of the screen, like rain (or petals, hearts...). */
    rain(colors: string[], n: number, speed = 1) {
      n = cnt(n);
      for (let i = 0; i < n; i++) {
        push({ kind: "spark", x: Math.random() * w, y: -10 - Math.random() * h * 0.4, vx: rnd(-0.5, 0.5), vy: rnd(2, 5) * speed, g: 0.03 * speed, drag: 0.995, life: 1.5, decay: 0.004 + Math.random() * 0.003, size: 2 + Math.random() * 3, color: colors[i % colors.length] });
      }
      start();
    },
    /** One creator-made particle layer at (x, y): kind, count, speed, shape and colors, repeated `repeat` times. Returns the timers so they can be cancelled. */
    emit(l: ParticleLayer, x: number, y: number, fallback: string[]) {
      const colors = l.colors.length ? l.colors : fallback;
      const once = () => {
        style = { shape: l.shape, emoji: l.emoji, size: l.size };
        try {
          const s = l.speed;
          if (l.kind === "burst") colors.forEach((c) => api.burst(x, y, c, Math.ceil(l.count / colors.length), 5 * s));
          else if (l.kind === "ring") for (let i = 0; i < Math.min(l.count, 6); i++) api.ring(x, y, colors[i % colors.length], 14 * s * (1 - i * 0.12));
          else if (l.kind === "implode") colors.forEach((c) => api.implode(x, y, c, Math.ceil(l.count / colors.length), 300 * s, 40));
          else if (l.kind === "fountain") api.fountain(x, y, colors, l.count, 13 * s);
          else if (l.kind === "confetti") api.confetti(colors, l.count);
          else if (l.kind === "embers") api.embers(colors, l.count);
          else api.rain(colors, l.count, s);
        } finally { style = null; }
      };
      const timers: ReturnType<typeof setTimeout>[] = [];
      for (let i = 0; i < l.repeat; i++) {
        const d = l.delayMs + i * l.gapMs;
        if (d === 0) once(); else timers.push(setTimeout(once, d));
      }
      return timers;
    },
    destroy() { gone = true; cancelAnimationFrame(raf); raf = 0; parts = []; window.removeEventListener("resize", resize); },
  };
  return api;
}
export type Particles = ReturnType<typeof createParticles>;
