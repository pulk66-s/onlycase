/** Effets d'ouverture : sons (Web Audio, aucun fichier), particules (canvas) et vibrations. */

export const RARITY_COLORS = {
  COMMON: "#9aa5b1", UNCOMMON: "#22c55e", RARE: "#3b82f6", EPIC: "#a855f7", LEGENDARY: "#f5b301",
} as const;

export const vibrate = (p: number | number[]) => {
  try { navigator.vibrate?.(p); } catch { /* non supporté */ }
};

/* ---------- Audio ---------- */
let AC: AudioContext | null = null;
let NB: AudioBuffer | null = null;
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
/** À appeler dans un geste utilisateur (clic) pour débloquer l'audio sur mobile. */
export const unlockAudio = () => { ac(); };

function env(g: GainNode, t: number, vol: number, dur: number) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}
function tone(f: number, dur = 0.3, type: OscillatorType = "sine", vol = 0.15, when = 0) {
  if (!enabled) return;
  const a = ac(); if (!a) return;
  const t = a.currentTime + when, o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t); env(g, t, vol, dur);
  o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + 0.05);
}
function noise(dur = 0.3, vol = 0.3, freq = 1000, type: BiquadFilterType = "lowpass", when = 0) {
  if (!enabled) return;
  const a = ac(); if (!a) return;
  if (!NB) {
    NB = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = NB.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = a.currentTime + when, s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
  s.buffer = NB; f.type = type; f.frequency.value = freq; env(g, t, vol, dur);
  s.connect(f); f.connect(g); g.connect(a.destination); s.start(t); s.stop(t + dur + 0.05);
}

export const sfx = {
  rumble(d: number) {
    if (!enabled) return;
    const a = ac(); if (!a) return;
    const t = a.currentTime, o = a.createOscillator(), f = a.createBiquadFilter(), g = a.createGain();
    o.type = "sawtooth"; o.frequency.setValueAtTime(40, t); o.frequency.exponentialRampToValueAtTime(120, t + d);
    f.type = "lowpass"; f.frequency.setValueAtTime(200, t); f.frequency.linearRampToValueAtTime(900, t + d);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.22, t + d * 0.85); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.08);
    o.connect(f); f.connect(g); g.connect(a.destination); o.start(t); o.stop(t + d + 0.1);
  },
  tier(i: number) {
    const f = [440, 554.37, 659.25, 880, 1108.73][i];
    tone(f, 0.45, "triangle", 0.16); tone(f * 1.5, 0.35, "sine", 0.05, 0.02); tone(f * 2, 0.3, "sine", 0.04, 0.04);
  },
  pop(r: number) { noise(0.35 + r * 0.12, 0.45, 600 + r * 500); tone(90, 0.4, "sine", 0.35); tone(60, 0.6, "sine", 0.25, 0.02); },
  legend() {
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((f, i) => tone(f, 0.7, "triangle", 0.13, i * 0.08));
    [523.25, 659.25, 783.99, 1046.5].forEach((f) => tone(f, 2.4, "sine", 0.06, 0.55));
    noise(1.6, 0.08, 6000, "highpass", 0.5);
  },
  flip() { noise(0.09, 0.18, 2500, "bandpass"); },
  tick() { tone(1900, 0.05, "square", 0.025); },
  ding() { tone(1318.5, 0.25, "sine", 0.12); tone(1975.5, 0.35, "sine", 0.08, 0.08); },
  complete() {
    [659.25, 783.99, 987.77, 1318.5].forEach((f, i) => tone(f, 0.5, "triangle", 0.14, i * 0.12));
    [659.25, 987.77, 1318.5].forEach((f) => tone(f, 1.8, "sine", 0.05, 0.5));
  },
};

/* ---------- Particules ---------- */
type Part = {
  kind: "spark" | "conf"; x: number; y: number; vx: number; vy: number; g: number; drag: number;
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
      if (p.kind === "conf") {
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
