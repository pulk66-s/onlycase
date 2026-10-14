/** Opening effects: sounds (Web Audio, no files), particles (canvas) and vibrations. */

export const RARITY_COLORS = {
  COMMON: "#9aa5b1", UNCOMMON: "#22c55e", RARE: "#3b82f6", EPIC: "#a855f7", LEGENDARY: "#f5b301",
} as const;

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
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3.2;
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

/* ---------- Particles ---------- */
type Part = {
  kind: "spark" | "conf" | "ring"; x: number; y: number; vx: number; vy: number; g: number; drag: number;
  life: number; decay: number; size: number; color: string; rot?: number; vr?: number;
};
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export function createParticles(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  let parts: Part[] = [];
  let raf = 0;
  let w = 0, h = 0;

  function resize() {
    const d = window.devicePixelRatio || 1;
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = w * d; canvas.height = h * d;
    ctx.setTransform(d, 0, 0, d, 0, 0);
  }
  function loop() {
    ctx.clearRect(0, 0, w, h);
    parts = parts.filter((p) => p.life > 0 && p.y < h + 60);
    for (const p of parts) {
      p.vx *= p.drag; p.vy = p.vy * p.drag + p.g; p.x += p.vx; p.y += p.vy; p.life -= p.decay;
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
      if (p.kind === "ring") {
        p.size += p.vr ?? 0; p.vr = (p.vr ?? 0) * 0.965;
        ctx.globalCompositeOperation = "lighter"; ctx.strokeStyle = p.color; ctx.lineWidth = 2 + 10 * Math.max(0, p.life);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, 7); ctx.stroke();
        ctx.globalCompositeOperation = "source-over";
      } else if (p.kind === "conf") {
        p.rot = (p.rot ?? 0) + (p.vr ?? 0);
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.fillStyle = p.color; ctx.fillRect(-p.size / 2, -p.size / 4, p.size, (p.size / 2) * Math.abs(Math.cos(p.rot * 2)) + 1);
        ctx.restore();
      } else {
        ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.4 + p.life * 0.6), 0, 7); ctx.fill();
        ctx.globalCompositeOperation = "source-over";
      }
    }
    ctx.globalAlpha = 1;
    raf = parts.length ? requestAnimationFrame(loop) : 0;
  }
  const start = () => { if (!raf) raf = requestAnimationFrame(loop); };
  resize();
  window.addEventListener("resize", resize);

  return {
    burst(x: number, y: number, color: string, n: number, speed = 5) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random());
        parts.push({ kind: "spark", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 0.06, drag: 0.965, life: 1, decay: 0.012 + Math.random() * 0.02, size: 2 + Math.random() * 3, color });
      }
      start();
    },
    /** Expanding shockwave ring. */
    ring(x: number, y: number, color: string, speed = 14) {
      parts.push({ kind: "ring", x, y, vx: 0, vy: 0, g: 0, drag: 1, life: 1, decay: 0.022, size: 8, vr: speed, color });
      start();
    },
    /** Sparks sucked into the point (x, y): the pack "charging". */
    implode(x: number, y: number, color: string, n: number, radius = 300, frames = 40) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, r = radius * (0.5 + Math.random() * 0.7), dx = Math.cos(a) * r, dy = Math.sin(a) * r;
        parts.push({ kind: "spark", x: x + dx, y: y + dy, vx: -dx / frames, vy: -dy / frames, g: 0, drag: 1, life: 1, decay: 1 / frames, size: 2.5 + Math.random() * 3, color });
      }
      start();
    },
    /** Upward jet of sparks (falls back down with gravity). */
    fountain(x: number, y: number, colors: string[], n: number, power = 13) {
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + rnd(-0.55, 0.55), v = power * (0.45 + Math.random() * 0.7);
        parts.push({ kind: "spark", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 0.22, drag: 0.985, life: 1.3, decay: 0.008 + Math.random() * 0.008, size: 2 + Math.random() * 3.5, color: colors[i % colors.length] });
      }
      start();
    },
    /** Embers drifting up from the bottom of the screen. */
    embers(colors: string[], n: number) {
      for (let i = 0; i < n; i++) {
        parts.push({ kind: "spark", x: Math.random() * w, y: h + 10, vx: rnd(-0.6, 0.6), vy: rnd(-4.5, -1.5), g: -0.01, drag: 0.995, life: 1.4, decay: 0.004 + Math.random() * 0.004, size: 2 + Math.random() * 3, color: colors[i % colors.length] });
      }
      start();
    },
    confetti(colors: string[], n: number) {
      for (let i = 0; i < n; i++) {
        parts.push({ kind: "conf", x: Math.random() * w, y: -20 - Math.random() * h * 0.5, vx: rnd(-2, 2), vy: rnd(2, 5), g: 0.04, drag: 0.99, life: 1.6, decay: 0.003 + Math.random() * 0.003, size: 7 + Math.random() * 6, rot: Math.random() * 6, vr: rnd(-0.2, 0.2), color: colors[i % colors.length] });
      }
      start();
    },
    destroy() { cancelAnimationFrame(raf); raf = 0; parts = []; window.removeEventListener("resize", resize); },
  };
}
export type Particles = ReturnType<typeof createParticles>;
