"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useT } from "@/i18n/provider";
import "./fx-studio.css";
import type { TFunction } from "@/i18n/translate";
import { fxLevel } from "@/lib/rarity";
import {
  defaultLayer, defaultSound, emptyOpeningFx, FX_MODES, FX_STEPS, FX_THEMES, isDefaultFx, isValidEmoji, MAX_COLORS, MAX_LAYERS, MAX_NOTES, openingFxSchema,
  PARTICLE_KINDS, PARTICLE_SHAPES, WAVES, type FxMode, type FxStep, type OpeningFx, type ParticleLayer, type SoundLayer, type StepFx,
} from "@/lib/opening-fx";
import { createParticles, playSound, unlockAudio, vibrate, type Particles } from "./fx";
import { Crate, Pack } from "./pack";
import { Stage, type Job } from "./stage";
import { PITY_DISABLED, type OpenResult, type Opening, type StudioCase, type StudioSeries, type TierFx } from "./types";

/* ---------- Labels ---------- */

const STEP_INFO: Record<FxStep, { icon: string; name: string; when: string }> = {
  tap: { icon: "👆", name: "Tap", when: "The player taps the pack to start a single opening." },
  charge: { icon: "⚡", name: "Charge", when: "The pack trembles and sucks in energy before the rarity steps." },
  tier: { icon: "📶", name: "Rarity steps", when: "Once per rarity level climbed, up to the best pull: the minimum level filters which steps fire." },
  suspense: { icon: "🌑", name: "Suspense", when: "The beat of darkness before a rare reveal. Adding effects here can also create a suspense beat for lower rarities." },
  open: { icon: "💥", name: "Opening", when: "The pack tears open (×1) or the case's lid flies off (×10)." },
  reveal: { icon: "🃏", name: "Card reveal", when: "Each card flips face up: the minimum level is that card's rarity." },
  complete: { icon: "🏆", name: "Collection complete", when: "The pull completes the collection." },
};
const MODE_LABEL: Record<FxMode, string> = { default: "Platform", add: "Add", replace: "Replace", none: "None" };
const MODE_HINT: Record<FxMode, string> = {
  default: "The platform effects play, untouched.",
  add: "Your effects play on top of the platform ones.",
  replace: "Only your effects play.",
  none: "Nothing plays at this step.",
};
const KIND_LABEL: Record<ParticleLayer["kind"], string> = {
  burst: "Burst", ring: "Shockwave", implode: "Implosion", fountain: "Fountain", confetti: "Confetti", embers: "Rising embers", rain: "Rain",
};
const SHAPE_LABEL: Record<ParticleLayer["shape"], string> = { dot: "Glow dot", star: "Star", heart: "Heart", square: "Pixel", emoji: "Emoji" };
const WAVE_LABEL: Record<SoundLayer["wave"], string> = { sine: "Sine (soft)", triangle: "Triangle (warm)", square: "Square (8-bit)", sawtooth: "Saw (bright)", noise: "Noise (air)" };
const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const noteName = (n: number) => `${NOTE_NAMES[((n % 12) + 12) % 12]}${5 + Math.floor(n / 12)}`;

/** Ready-made sounds, added as a new layer the creator can then tweak. */
const SOUND_TEMPLATES: { name: string; layer: Partial<SoundLayer> }[] = [
  { name: "Bell", layer: { wave: "sine", notes: [12], duration: 1.2, attack: 0.005, volume: 0.55 } },
  { name: "Major chord", layer: { wave: "triangle", notes: [0, 4, 7, 12], stepMs: 0, duration: 1.6, attack: 0.05, volume: 0.35 } },
  { name: "Rising arpeggio", layer: { wave: "sine", notes: [0, 4, 7, 12, 16, 19, 24], stepMs: 70, duration: 0.5, volume: 0.4 } },
  { name: "Falling arpeggio", layer: { wave: "sine", notes: [24, 19, 16, 12, 7, 4, 0], stepMs: 70, duration: 0.5, volume: 0.4 } },
  { name: "Shimmer", layer: { wave: "sine", notes: [24, 28, 31, 36], stepMs: 40, duration: 0.9, volume: 0.25 } },
  { name: "Coin", layer: { wave: "square", notes: [19, 24], stepMs: 80, duration: 0.25, filter: 5000, volume: 0.3 } },
  { name: "Laser", layer: { wave: "square", notes: [24], glide: -24, duration: 0.3, filter: 4000, volume: 0.3 } },
  { name: "Kick", layer: { wave: "sine", notes: [-36], glide: -12, duration: 0.35, attack: 0.002, filter: 600, volume: 0.9 } },
  { name: "Bass drop", layer: { wave: "sawtooth", notes: [-24], glide: -12, duration: 1, filter: 500, volume: 0.6 } },
  { name: "Riser", layer: { wave: "sawtooth", notes: [-12], glide: 24, duration: 1.5, attack: 1.2, filter: 2000, volume: 0.3 } },
  { name: "Whoosh", layer: { wave: "noise", notes: [0], duration: 0.8, attack: 0.4, filter: 1500, volume: 0.45 } },
  { name: "Glitch", layer: { wave: "square", notes: [0, 13, -5, 18], stepMs: 30, duration: 0.05, filter: 6000, volume: 0.3 } },
];

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const sameFx = (a: OpeningFx, b: OpeningFx) => JSON.stringify(a) === JSON.stringify(b);

/* ---------- Small controls ---------- */

function Slider({ label, value, min, max, step = 1, format, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; format?: (v: number) => string; onChange: (v: number) => void;
}) {
  return (
    <label className="fxs-slider">
      <span>{label}<b>{format ? format(value) : value}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="fxs-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} type="button" role="radio" aria-checked={value === o.v} className={value === o.v ? "on" : ""} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

function Colors({ colors, onChange, t }: { colors: string[]; onChange: (c: string[]) => void; t: TFunction }) {
  return (
    <div className="fxs-colors">
      {colors.length === 0 && <span className="note">{t("Rarity color + white")}</span>}
      {colors.map((c, i) => (
        <span key={i} className="fxs-color">
          <input type="color" value={c} onChange={(e) => onChange(colors.map((x, j) => (j === i ? e.target.value : x)))} aria-label={t("Color {n}", { n: i + 1 })} />
          <button type="button" onClick={() => onChange(colors.filter((_, j) => j !== i))} aria-label={t("Remove color")}>×</button>
        </span>
      ))}
      {colors.length < MAX_COLORS && <button type="button" className="iconbtn" onClick={() => onChange([...colors, colors.at(-1) ?? "#00aff0"])} aria-label={t("Add a color")}>+</button>}
    </div>
  );
}

/* ---------- Editor ---------- */

/**
 * Advanced opening-effects menu of a drop: the opening is cut into steps; for each one the creator keeps, adds to,
 * replaces or mutes the platform visuals and sounds, with particle layers and a small synthesizer, and previews the whole opening live.
 */
export function OpeningFxEditor({ c, series, onSave, onClose }: {
  c: StudioCase; series: StudioSeries; onSave: (fx: OpeningFx | null) => Promise<boolean>; onClose: () => void;
}) {
  const t = useT();
  const saved = useMemo(() => c.openingFx ?? emptyOpeningFx(), [c.openingFx]);
  const [fx, setFx] = useState<OpeningFx>(() => clone(saved));
  const [sel, setSel] = useState<FxStep>("open");
  const [tab, setTab] = useState<"visual" | "sound">("visual");
  const [io, setIo] = useState<string | null>(null);
  const [ioErr, setIoErr] = useState("");
  const [preview, setPreview] = useState<Job | null>(null);
  const [pvTier, setPvTier] = useState(series.tiers.length - 1);
  const [pvComplete, setPvComplete] = useState(false);
  const [pvOriginal, setPvOriginal] = useState(false);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<HTMLDivElement>(null);
  const partsRef = useRef<Particles | null>(null);
  const [padFlash, setPadFlash] = useState<{ k: number; white: boolean }>({ k: 0, white: false });
  const [padGlow, setPadGlow] = useState<string | null>(null);

  const dirty = !sameFx(fx, saved);
  const valid = openingFxSchema.safeParse(fx).success;
  const st = fx.steps[sel];
  const others = series.cases.filter((x) => x.id !== c.id && x.openingFx);

  useEffect(() => {
    const p = createParticles(canvasRef.current!);
    partsRef.current = p;
    return () => { p.destroy(); partsRef.current = null; };
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && !preview && !io) close(); };
    window.addEventListener("keydown", h);
    document.documentElement.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", h); document.documentElement.style.overflow = ""; };
  });

  function close() {
    if (dirty && !window.confirm(t("Leave without saving your opening effects?"))) return;
    onClose();
  }
  const setStep = (patch: (s: StepFx) => void) => setFx((cur) => { const n = clone(cur); patch(n.steps[sel]); return n; });
  const setLayer = (i: number, patch: Partial<ParticleLayer>) => setStep((s) => { s.visual.layers[i] = { ...s.visual.layers[i], ...patch }; });
  const setSound = (i: number, patch: Partial<SoundLayer>) => setStep((s) => { s.sound.layers[i] = { ...s.sound.layers[i], ...patch }; });

  /* Levels 0-4 named after the collection's rarities that trigger them. */
  const levelNames = useMemo(() => [0, 1, 2, 3, 4].map((lv) => series.tiers.filter((_, i) => fxLevel(i, series.tiers.length) === lv).map((x) => x.label).join(" / ")), [series.tiers]);
  const levelOptions = [0, 1, 2, 3, 4].filter((lv) => levelNames[lv]);
  const topColor = series.tiers.at(-1)?.color ?? "#f5b301";

  /** Plays the custom part of the selected step on the test pad. */
  function testStep(only?: { layer?: ParticleLayer; sound?: SoundLayer }) {
    unlockAudio();
    const b = padRef.current?.getBoundingClientRect();
    const x = b ? b.left + b.width / 2 : innerWidth / 2, y = b ? b.top + b.height / 2 : innerHeight / 2;
    if (only?.layer) { partsRef.current?.emit(only.layer, x, y, [topColor, "#ffffff"]); return; }
    if (only?.sound) { playSound([only.sound]); return; }
    const v = st.visual;
    if (st.sound.mode === "add" || st.sound.mode === "replace") playSound(st.sound.layers);
    if (v.mode !== "add" && v.mode !== "replace") return;
    for (const l of v.layers) partsRef.current?.emit(l, x, y, [topColor, "#ffffff"]);
    if (v.shake) padRef.current?.animate(Array.from({ length: 8 }, () => ({ transform: `translate(${(Math.random() * 2 - 1) * v.shake}px,${(Math.random() * 2 - 1) * v.shake}px)` })).concat([{ transform: "none" }]), { duration: 420 });
    if (v.punch) padRef.current?.animate([{ scale: 1 }, { scale: 1 + v.punch * 3, offset: 0.18 }, { scale: 1 }], { duration: 420, easing: "ease-out" });
    if (v.flash !== "none") setPadFlash((f) => ({ k: f.k + 1, white: v.flash === "white" }));
    setPadGlow(v.glow);
    if (v.vibrate) vibrate(v.vibrate);
  }

  /** A full opening on the real stage, with this collection's photos and a chosen best rarity. */
  function runPreview(quantity: 1 | 10) {
    unlockAudio();
    const tiers = series.tiers, drawable = series.photos.filter((p) => !p.isBonus && !p.hidden);
    const tierFx = (i: number): TierFx => ({ key: tiers[i].key, label: tiers[i].label, color: tiers[i].color, level: fxLevel(i, tiers.length), index: i });
    const pick = (i: number, k: number) => {
      const pool = drawable.filter((p) => p.rarity === tiers[i].key);
      const p = (pool.length ? pool : drawable)[k % Math.max(1, (pool.length ? pool : drawable).length)];
      return p ? { id: p.id, number: p.number, title: p.title, imageUrl: p.imageUrl, kind: p.kind } : { id: "x", number: 1, title: series.title, imageUrl: "", kind: "image" as const };
    };
    const ranks = quantity === 1 ? [pvTier] : [pvTier, ...Array.from({ length: 9 }, () => Math.min(pvTier, Math.floor(Math.random() * Math.min(3, tiers.length))))];
    const openings: Opening[] = ranks.map((i, k) => ({ index: k, rarity: tiers[i].key, tier: tierFx(i), photo: pick(i, k), isNew: k % 3 === 0, foil: quantity === 10 && k === 4, shardsGained: k % 3 === 0 ? 0 : tiers[i].shards }));
    const result: OpenResult = { purchaseId: "preview", openings, pity: { sinceLegendary: 0, sinceRare: 0 }, shardBalance: 0, seriesCompleted: pvComplete };
    setPreview({ kind: "open", id: crypto.randomUUID(), quantity, promise: Promise.resolve(result), free: true });
  }

  async function save() {
    setSaving(true);
    try { await onSave(isDefaultFx(fx) ? null : fx); } finally { setSaving(false); }
  }
  function applyImport() {
    try {
      const r = openingFxSchema.safeParse(JSON.parse(io ?? ""));
      if (!r.success) { setIoErr(t("This is not a valid effects configuration.")); return; }
      setFx(r.data); setIo(null); setIoErr("");
    } catch { setIoErr(t("This is not valid JSON.")); }
  }
  const modeOpts = FX_MODES.map((m) => ({ v: m, label: t(MODE_LABEL[m]) }));
  const custom = (m: FxMode) => m === "add" || m === "replace";

  return (
    <div className="fxs" role="dialog" aria-modal="true" aria-labelledby="fxs-title">
      <canvas ref={canvasRef} className="fxs-canvas" />
      <header className="fxs-head">
        <button className="auth-link" onClick={close}>{t("← Back to the studio")}</button>
        <div className="fxs-title">
          <div className="eyebrow">{t("Advanced · Opening effects")}</div>
          <h2 id="fxs-title">{c.name}</h2>
        </div>
        <div className="fxs-actions">
          {dirty && <button className="auth-link" onClick={() => setFx(clone(saved))}>{t("Undo changes")}</button>}
          <button className="btn btn-primary btn-sm" disabled={!dirty || !valid || saving} onClick={() => void save()}>{saving ? t("Saving…") : t("Save effects")}</button>
        </div>
      </header>

      <div className="fxs-toolbar">
        <label className="inline-label">{t("Start from a theme")}
          <select value="" onChange={(e) => {
            const th = FX_THEMES.find((x) => x.id === e.target.value);
            if (th && (!dirty || window.confirm(t("Replace your current effects with this theme?")))) setFx(th.build());
          }}>
            <option value="">{t("Choose…")}</option>
            {FX_THEMES.map((th) => <option key={th.id} value={th.id}>{t(th.name)}</option>)}
          </select>
        </label>
        {others.length > 0 && (
          <label className="inline-label">{t("Copy from another drop")}
            <select value="" onChange={(e) => { const o = others.find((x) => x.id === e.target.value); if (o?.openingFx) setFx(clone(o.openingFx)); }}>
              <option value="">{t("Choose…")}</option>
              {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
        )}
        <div className="fxs-tempo">
          <Slider label={t("Build-up tempo")} value={fx.tempo} min={0.6} max={1.6} step={0.05} format={(v) => (v < 0.95 ? t("faster ×{v}", { v: v.toFixed(2) }) : v > 1.05 ? t("slower ×{v}", { v: v.toFixed(2) }) : t("normal"))} onChange={(v) => setFx((f) => ({ ...f, tempo: v }))} />
        </div>
        <div className="row">
          <button className="btn btn-outline btn-sm" onClick={() => { setIo(JSON.stringify(fx, null, 2)); setIoErr(""); }}>{t("Import / export")}</button>
          <button className="btn btn-outline btn-sm danger" disabled={isDefaultFx(fx)} onClick={() => { if (window.confirm(t("Go back to the platform effects for every step?"))) setFx(emptyOpeningFx()); }}>{t("Reset all")}</button>
        </div>
      </div>

      <div className="fxs-body">
        <nav className="fxs-steps" aria-label={t("Opening steps")}>
          <p className="note">{t("The opening, step by step. Pick a step to change what it looks and sounds like.")}</p>
          <ol>
            {FX_STEPS.map((s, i) => {
              const v = fx.steps[s].visual.mode, so = fx.steps[s].sound.mode;
              return (
                <li key={s}>
                  <button className={`fxs-step${sel === s ? " on" : ""}${v !== "default" || so !== "default" ? " custom" : ""}`} onClick={() => setSel(s)}>
                    <span className="fxs-step-n">{i + 1}</span>
                    <span className="fxs-step-i" aria-hidden="true">{STEP_INFO[s].icon}</span>
                    <span className="fxs-step-t"><b>{t(STEP_INFO[s].name)}</b>
                      <small><i className={`m-${v}`}>👁 {t(MODE_LABEL[v])}</i><i className={`m-${so}`}>♪ {t(MODE_LABEL[so])}</i></small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <main className="fxs-main">
          <div className="fxs-stephead">
            <h3>{STEP_INFO[sel].icon} {t(STEP_INFO[sel].name)}</h3>
            <p className="sub">{t(STEP_INFO[sel].when)}</p>
            {levelOptions.length > 1 && (
              <label className="inline-label">{t("Your effects fire from")}
                <select value={st.minLevel} onChange={(e) => setStep((s) => { s.minLevel = Number(e.target.value); })}>
                  {levelOptions.map((lv) => <option key={lv} value={lv}>{lv === 0 ? t("Every rarity") : t("{names} and above", { names: levelNames[lv] })}</option>)}
                </select>
                {st.minLevel > 0 && <small className="note">{t("Below that, the platform effects of this step play.")}</small>}
              </label>
            )}
          </div>

          <div className="fxs-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "visual"} className={tab === "visual" ? "on" : ""} onClick={() => setTab("visual")}>👁 {t("Visual")}</button>
            <button role="tab" aria-selected={tab === "sound"} className={tab === "sound" ? "on" : ""} onClick={() => setTab("sound")}>♪ {t("Sound")}</button>
          </div>

          {tab === "visual" ? (
            <section className="fxs-panel">
              <Segmented label={t("Visual mode")} value={st.visual.mode} options={modeOpts} onChange={(m) => setStep((s) => { s.visual.mode = m; if (custom(m) && s.visual.layers.length === 0) s.visual.layers.push(defaultLayer()); })} />
              <p className="note">{t(MODE_HINT[st.visual.mode])}</p>
              {custom(st.visual.mode) && (
                <>
                  <h4>{t("Particle layers ({n}/{max})", { n: st.visual.layers.length, max: MAX_LAYERS })}</h4>
                  {st.visual.layers.map((l, i) => (
                    <div key={i} className="fxs-layer">
                      <div className="row between">
                        <b>{t("Layer {n}", { n: i + 1 })}</b>
                        <span className="tierbtns">
                          <button className="iconbtn" onClick={() => testStep({ layer: l })} aria-label={t("Play this layer")}>▶</button>
                          <button className="iconbtn" disabled={st.visual.layers.length >= MAX_LAYERS} onClick={() => setStep((s) => { s.visual.layers.splice(i + 1, 0, clone(l)); })} aria-label={t("Duplicate")}>⧉</button>
                          <button className="iconbtn danger" onClick={() => setStep((s) => { s.visual.layers.splice(i, 1); })} aria-label={t("Delete")}>✕</button>
                        </span>
                      </div>
                      <div className="fxs-grid">
                        <label className="inline-label">{t("Effect")}
                          <select value={l.kind} onChange={(e) => setLayer(i, { kind: e.target.value as ParticleLayer["kind"] })}>
                            {PARTICLE_KINDS.map((k) => <option key={k} value={k}>{t(KIND_LABEL[k])}</option>)}
                          </select>
                        </label>
                        <label className="inline-label">{t("Shape")}
                          <select value={l.shape} onChange={(e) => setLayer(i, { shape: e.target.value as ParticleLayer["shape"], emoji: e.target.value === "emoji" ? l.emoji ?? "✨" : undefined })}>
                            {PARTICLE_SHAPES.map((k) => <option key={k} value={k}>{t(SHAPE_LABEL[k])}</option>)}
                          </select>
                        </label>
                        {l.shape === "emoji" && (
                          <label className="inline-label">{t("Emoji")}
                            <input type="text" className={`fxs-emoji${isValidEmoji(l.emoji) ? "" : " bad"}`} aria-invalid={!isValidEmoji(l.emoji)} value={l.emoji ?? ""} maxLength={16} onChange={(e) => setLayer(i, { emoji: e.target.value.trim() })} />
                          </label>
                        )}
                      </div>
                      <Colors colors={l.colors} onChange={(colors) => setLayer(i, { colors })} t={t} />
                      <div className="fxs-sliders">
                        <Slider label={l.kind === "ring" ? t("Rings") : t("Particles")} value={l.count} min={1} max={l.kind === "ring" ? 6 : 300} onChange={(v) => setLayer(i, { count: v })} />
                        <Slider label={t("Speed / spread")} value={l.speed} min={0.2} max={3} step={0.1} format={(v) => `×${v.toFixed(1)}`} onChange={(v) => setLayer(i, { speed: v })} />
                        <Slider label={t("Size")} value={l.size} min={0.5} max={4} step={0.1} format={(v) => `×${v.toFixed(1)}`} onChange={(v) => setLayer(i, { size: v })} />
                        <Slider label={t("Delay")} value={l.delayMs} min={0} max={3000} step={50} format={(v) => `${v} ms`} onChange={(v) => setLayer(i, { delayMs: v })} />
                        <Slider label={t("Repeat")} value={l.repeat} min={1} max={6} format={(v) => `×${v}`} onChange={(v) => setLayer(i, { repeat: v })} />
                        {l.repeat > 1 && <Slider label={t("Interval")} value={l.gapMs} min={50} max={1500} step={10} format={(v) => `${v} ms`} onChange={(v) => setLayer(i, { gapMs: v })} />}
                      </div>
                    </div>
                  ))}
                  {st.visual.layers.length < MAX_LAYERS && (
                    <div className="row">{PARTICLE_KINDS.map((k) => <button key={k} className="btn btn-outline btn-sm" onClick={() => setStep((s) => { s.visual.layers.push(defaultLayer(k)); })}>+ {t(KIND_LABEL[k])}</button>)}</div>
                  )}

                  <h4>{t("Screen")}</h4>
                  <div className="fxs-sliders">
                    <Slider label={t("Shake")} value={st.visual.shake} min={0} max={30} format={(v) => (v ? `${v} px` : t("off"))} onChange={(v) => setStep((s) => { s.visual.shake = v; })} />
                    <Slider label={t("Zoom punch")} value={st.visual.punch} min={0} max={0.12} step={0.005} format={(v) => (v ? `+${Math.round(v * 100)}%` : t("off"))} onChange={(v) => setStep((s) => { s.visual.punch = v; })} />
                    <Slider label={t("Vibration (phones)")} value={st.visual.vibrate} min={0} max={400} step={10} format={(v) => (v ? `${v} ms` : t("off"))} onChange={(v) => setStep((s) => { s.visual.vibrate = v; })} />
                  </div>
                  <div className="fxs-grid">
                    <label className="inline-label">{t("Flash")}
                      <select value={st.visual.flash} onChange={(e) => setStep((s) => { s.visual.flash = e.target.value as StepFx["visual"]["flash"]; })}>
                        <option value="none">{t("None")}</option><option value="color">{t("Halo color")}</option><option value="white">{t("White")}</option>
                      </select>
                    </label>
                    <label className="check small"><input type="checkbox" checked={st.visual.glow !== null} onChange={(e) => setStep((s) => { s.visual.glow = e.target.checked ? topColor : null; })} />{t("Halo color")}
                      {st.visual.glow !== null && <input type="color" value={st.visual.glow} onChange={(e) => setStep((s) => { s.visual.glow = e.target.value; })} aria-label={t("Halo color")} />}
                    </label>
                  </div>
                </>
              )}
            </section>
          ) : (
            <section className="fxs-panel">
              <Segmented label={t("Sound mode")} value={st.sound.mode} options={modeOpts} onChange={(m) => setStep((s) => { s.sound.mode = m; if (custom(m) && s.sound.layers.length === 0) s.sound.layers.push(defaultSound()); })} />
              <p className="note">{t(MODE_HINT[st.sound.mode])}</p>
              {custom(st.sound.mode) && (
                <>
                  <h4>{t("Synth layers ({n}/{max})", { n: st.sound.layers.length, max: MAX_LAYERS })}</h4>
                  {st.sound.layers.map((l, i) => <SoundEditor key={i} l={l} i={i} t={t} onChange={(p) => setSound(i, p)} onPlay={() => testStep({ sound: l })} onDelete={() => setStep((s) => { s.sound.layers.splice(i, 1); })} />)}
                  {st.sound.layers.length < MAX_LAYERS && (
                    <label className="inline-label">{t("Add a sound")}
                      <select value="" onChange={(e) => {
                        const tpl = SOUND_TEMPLATES.find((x) => x.name === e.target.value);
                        if (tpl) { const layer = { ...defaultSound(), ...tpl.layer }; setStep((s) => { s.sound.layers.push(layer); }); unlockAudio(); playSound([layer]); }
                      }}>
                        <option value="">{t("Choose a starting sound…")}</option>
                        {SOUND_TEMPLATES.map((x) => <option key={x.name} value={x.name}>{t(x.name)}</option>)}
                      </select>
                    </label>
                  )}
                </>
              )}
            </section>
          )}
        </main>

        <aside className="fxs-side">
          <div className="fxs-padbox">
            <div ref={padRef} className="fxs-pad" style={{ "--glow": padGlow ?? topColor } as CSSProperties}>
              <div key={padFlash.k} className={`fxs-flash${padFlash.k ? " go" : ""}${padFlash.white ? " white" : ""}`} />
              <div className="fxs-pad-art">{sel === "open" ? <Crate title={series.title} /> : <Pack title={series.title} still />}</div>
            </div>
            <button className="btn btn-outline wide" onClick={() => testStep()} disabled={!custom(st.visual.mode) && !custom(st.sound.mode)}>▶ {t("Test this step")}</button>
            <p className="note">{t("Plays only your effects for this step. Use the preview to see the whole opening.")}</p>
          </div>
          <div className="fxs-preview">
            <h4>{t("Live preview")}</h4>
            <label className="inline-label">{t("Best pull")}
              <select value={pvTier} onChange={(e) => setPvTier(Number(e.target.value))}>
                {series.tiers.map((tr, i) => <option key={tr.key} value={i}>{tr.label}</option>)}
              </select>
            </label>
            <label className="check small"><input type="checkbox" checked={pvComplete} onChange={(e) => setPvComplete(e.target.checked)} />{t("Completes the collection")}</label>
            <label className="check small"><input type="checkbox" checked={pvOriginal} onChange={(e) => setPvOriginal(e.target.checked)} />{t("Compare: platform effects only")}</label>
            <div className="row">
              <button className="btn btn-primary btn-sm" onClick={() => runPreview(1)}>▶ {t("Preview ×1")}</button>
              <button className="btn btn-gold btn-sm" onClick={() => runPreview(10)}>▶ {t("Preview ×10")}</button>
            </div>
            <p className="note">{t("Nothing is bought or drawn: the preview uses your own photos.")}</p>
          </div>
        </aside>
      </div>

      {io !== null && (
        <div className="modal-back" onClick={() => setIo(null)}>
          <div className="modal fxs-io" role="dialog" aria-modal="true" aria-label={t("Import / export")} onClick={(e) => e.stopPropagation()}>
            <h3>{t("Import / export")}</h3>
            <p className="note">{t("Copy this configuration to reuse it elsewhere, or paste one and apply it.")}</p>
            <textarea rows={14} value={io} onChange={(e) => { setIo(e.target.value); setIoErr(""); }} spellCheck={false} />
            {ioErr && <p className="auth-msg error">{ioErr}</p>}
            <div className="actions">
              <button className="btn btn-ghost" onClick={() => void navigator.clipboard?.writeText(io)}>{t("Copy")}</button>
              <button className="btn btn-ghost" onClick={() => setIo(null)}>{t("Cancel")}</button>
              <button className="btn btn-primary" onClick={applyImport}>{t("Apply")}</button>
            </div>
          </div>
        </div>
      )}
      {preview && (
        <Stage key={preview.id} job={preview} onClose={() => setPreview(null)} onAgain={() => {}}
          ctx={{ seriesTitle: series.title, total: series.photos.filter((p) => !p.isBonus).length, ownedBefore: 0, pityCfg: { softStart: PITY_DISABLED, softStep: 0, hard: PITY_DISABLED, rareEvery: PITY_DISABLED }, canBuy: () => false, labels: { one: "", ten: "" }, fx: pvOriginal ? null : fx, preview: true }} />
      )}
    </div>
  );
}

function SoundEditor({ l, i, t, onChange, onPlay, onDelete }: {
  l: SoundLayer; i: number; t: TFunction; onChange: (p: Partial<SoundLayer>) => void; onPlay: () => void; onDelete: () => void;
}) {
  const notesKey = l.notes.join(" ");
  const [text, setText] = useState(notesKey);
  const [synced, setSynced] = useState(notesKey);
  // keeps the text box in sync when the notes change from elsewhere (transpose, template), without clobbering what is being typed
  if (synced !== notesKey) {
    setSynced(notesKey);
    if (text.trim().split(/[\s,]+/).map(Number).join(" ") !== notesKey) setText(notesKey);
  }
  const parse = (v: string) => {
    setText(v);
    const n = v.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (n.length >= 1 && n.length <= MAX_NOTES && n.every((x) => Number.isInteger(x) && x >= -36 && x <= 36)) onChange({ notes: n });
  };
  const transpose = (d: number) => onChange({ notes: l.notes.map((n) => Math.max(-36, Math.min(36, n + d))) });
  const field = (label: string, node: ReactNode) => <label className="inline-label">{label}{node}</label>;
  return (
    <div className="fxs-layer">
      <div className="row between">
        <b>{t("Sound {n}", { n: i + 1 })}</b>
        <span className="tierbtns">
          <button className="iconbtn" onClick={onPlay} aria-label={t("Play this sound")}>▶</button>
          <button className="iconbtn danger" onClick={onDelete} aria-label={t("Delete")}>✕</button>
        </span>
      </div>
      <div className="fxs-grid">
        {field(t("Waveform"), (
          <select value={l.wave} onChange={(e) => onChange({ wave: e.target.value as SoundLayer["wave"] })}>
            {WAVES.map((w) => <option key={w} value={w}>{t(WAVE_LABEL[w])}</option>)}
          </select>
        ))}
        {field(t("Notes (semitones from C5)"), <input type="text" value={text} onChange={(e) => parse(e.target.value)} placeholder="0 4 7 12" />)}
      </div>
      <div className="fxs-notes">
        {l.notes.map((n, k) => <span key={k} className="fxs-note">{noteName(n)}</span>)}
        <button className="btn btn-outline btn-sm" onClick={() => transpose(-12)}>{t("Octave −")}</button>
        <button className="btn btn-outline btn-sm" onClick={() => transpose(12)}>{t("Octave +")}</button>
      </div>
      <div className="fxs-sliders">
        <Slider label={t("Volume")} value={l.volume} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onChange({ volume: v })} />
        {l.notes.length > 1 && <Slider label={t("Arpeggio speed")} value={l.stepMs} min={0} max={800} step={5} format={(v) => (v ? `${v} ms` : t("chord"))} onChange={(v) => onChange({ stepMs: v })} />}
        <Slider label={t("Length")} value={l.duration} min={0.03} max={4} step={0.01} format={(v) => `${v.toFixed(2)} s`} onChange={(v) => onChange({ duration: v })} />
        <Slider label={t("Attack")} value={l.attack} min={0.001} max={1.5} step={0.001} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => onChange({ attack: v })} />
        <Slider label={t("Pitch glide")} value={l.glide} min={-36} max={36} format={(v) => (v ? t("{n} semitones", { n: v > 0 ? `+${v}` : v }) : t("off"))} onChange={(v) => onChange({ glide: v })} />
        <Slider label={l.wave === "noise" ? t("Noise color") : t("Brightness (filter)")} value={l.filter} min={80} max={16000} step={10} format={(v) => `${v} Hz`} onChange={(v) => onChange({ filter: v })} />
        <Slider label={t("Delay")} value={l.delayMs} min={0} max={3000} step={10} format={(v) => `${v} ms`} onChange={(v) => onChange({ delayMs: v })} />
      </div>
    </div>
  );
}
