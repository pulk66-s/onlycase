import { z } from "./zod";

/**
 * Creator-made opening effects of a drop (stored in Case.openingFx). Shared by the server (validation)
 * and the browser (studio editor and opening stage). Purely cosmetic: it never touches the draw.
 *
 * The opening is cut into steps; each step can keep the platform effects, add custom ones on top,
 * replace them, or go silent/blank, separately for visuals and sound.
 */
export const FX_STEPS = ["tap", "charge", "tier", "suspense", "open", "reveal", "complete"] as const;
export type FxStep = (typeof FX_STEPS)[number];

export const FX_MODES = ["default", "add", "replace", "none"] as const;
export type FxMode = (typeof FX_MODES)[number];

export const PARTICLE_KINDS = ["burst", "ring", "implode", "fountain", "confetti", "embers", "rain"] as const;
export type ParticleKind = (typeof PARTICLE_KINDS)[number];
export const PARTICLE_SHAPES = ["dot", "star", "heart", "square", "emoji"] as const;
export type ParticleShape = (typeof PARTICLE_SHAPES)[number];
export const WAVES = ["sine", "triangle", "square", "sawtooth", "noise"] as const;
export type Wave = (typeof WAVES)[number];

export const MAX_LAYERS = 4;
export const MAX_NOTES = 8;
export const MAX_COLORS = 4;

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
/** One emoji (with its modifiers): the only free text, so nothing readable can be smuggled into the opening. */
const emoji = z.string().max(16).regex(/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️)+$/u);
export const isValidEmoji = (s: string | undefined) => emoji.safeParse(s).success;

export const particleLayerSchema = z.object({
  kind: z.enum(PARTICLE_KINDS),
  shape: z.enum(PARTICLE_SHAPES).default("dot"),
  emoji: emoji.optional(),
  /** Empty: the rarity color + white. */
  colors: z.array(color).max(MAX_COLORS).default([]),
  count: z.int().min(1).max(300).default(40),
  /** Speed / spread multiplier. */
  speed: z.number().min(0.2).max(3).default(1),
  size: z.number().min(0.5).max(4).default(1),
  delayMs: z.int().min(0).max(3000).default(0),
  repeat: z.int().min(1).max(6).default(1),
  gapMs: z.int().min(50).max(1500).default(250),
});
export type ParticleLayer = z.infer<typeof particleLayerSchema>;

export const visualSchema = z.object({
  mode: z.enum(FX_MODES).default("default"),
  layers: z.array(particleLayerSchema).max(MAX_LAYERS).default([]),
  /** Screen shake in px (0 = none). */
  shake: z.number().min(0).max(30).default(0),
  /** Zoom punch on the whole stage (0 = none, 0.1 = +10%). */
  punch: z.number().min(0).max(0.12).default(0),
  flash: z.enum(["none", "color", "white"]).default("none"),
  /** Halo color behind the pack/card for this step (null: keep the rarity color). */
  glow: color.nullable().default(null),
  /** Phone vibration in ms (0 = none). */
  vibrate: z.int().min(0).max(400).default(0),
});
export type VisualFx = z.infer<typeof visualSchema>;

export const soundLayerSchema = z.object({
  wave: z.enum(WAVES).default("sine"),
  /** Semitones relative to C5 (523.25 Hz), played one after the other (an arpeggio) or all at once when stepMs is 0. */
  notes: z.array(z.int().min(-36).max(36)).min(1).max(MAX_NOTES).default([0]),
  stepMs: z.int().min(0).max(800).default(80),
  /** Length of each note, in seconds. */
  duration: z.number().min(0.03).max(4).default(0.6),
  attack: z.number().min(0.001).max(1.5).default(0.01),
  /** Pitch slide over the note, in semitones (negative: falls). */
  glide: z.number().min(-36).max(36).default(0),
  /** Low-pass cutoff in Hz (for "noise", a band-pass center). */
  filter: z.int().min(80).max(16000).default(8000),
  volume: z.number().min(0).max(1).default(0.5),
  delayMs: z.int().min(0).max(3000).default(0),
});
export type SoundLayer = z.infer<typeof soundLayerSchema>;

export const soundSchema = z.object({
  mode: z.enum(FX_MODES).default("default"),
  layers: z.array(soundLayerSchema).max(MAX_LAYERS).default([]),
});
export type SoundFx = z.infer<typeof soundSchema>;

export const stepSchema = z.object({
  /** Lowest effect level (0 = most common ... 4 = rarest) that triggers the custom effects of this step. */
  minLevel: z.int().min(0).max(4).default(0),
  visual: visualSchema.default(() => visualSchema.parse({})),
  sound: soundSchema.default(() => soundSchema.parse({})),
});
export type StepFx = z.infer<typeof stepSchema>;

const stepD = () => stepSchema.default(() => stepSchema.parse({}));
const stepsSchema = z.object({
  tap: stepD(), charge: stepD(), tier: stepD(), suspense: stepD(), open: stepD(), reveal: stepD(), complete: stepD(),
});

export const openingFxSchema = z.object({
  version: z.literal(1).default(1),
  /** Speed of the build-up (charge, rarity steps, suspense): 0.6 = faster, 1.6 = slower. */
  tempo: z.number().min(0.6).max(1.6).default(1),
  steps: stepsSchema.default(() => stepsSchema.parse({})),
});
export type OpeningFx = z.infer<typeof openingFxSchema>;

export const emptyOpeningFx = (): OpeningFx => openingFxSchema.parse({});
export const defaultLayer = (kind: ParticleKind = "burst"): ParticleLayer => particleLayerSchema.parse({ kind });
export const defaultSound = (): SoundLayer => soundLayerSchema.parse({});

/** Stored value -> config, or null when absent/invalid (an invalid stored value must never break an opening). */
export function readOpeningFx(raw: unknown): OpeningFx | null {
  if (raw == null) return null;
  const r = openingFxSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** True when nothing differs from the platform defaults (stored as null). */
export const isDefaultFx = (fx: OpeningFx) => JSON.stringify(fx) === JSON.stringify(emptyOpeningFx());

/** Number of steps the creator changed (for the studio summary). */
export const customizedSteps = (fx: OpeningFx | null) =>
  fx ? FX_STEPS.filter((s) => fx.steps[s].visual.mode !== "default" || fx.steps[s].sound.mode !== "default").length : 0;

/* ---------- Ready-made themes (starting points in the studio) ---------- */

const L = (p: Partial<ParticleLayer> & { kind: ParticleKind }) => particleLayerSchema.parse(p);
const S = (p: Partial<SoundLayer>) => soundLayerSchema.parse(p);
const step = (p: { minLevel?: number; visual?: Partial<VisualFx>; sound?: Partial<SoundFx> }) => stepSchema.parse(p);

export const FX_THEMES: { id: string; name: string; build: () => OpeningFx }[] = [
  {
    id: "neon", name: "Neon arcade",
    build: () => openingFxSchema.parse({
      tempo: 0.85,
      steps: {
        charge: step({ visual: { mode: "add", layers: [L({ kind: "implode", colors: ["#00f0ff", "#ff2bd6"], count: 60, shape: "square", size: 0.8 })] },
          sound: { mode: "replace", layers: [S({ wave: "square", notes: [-12, -5, 0, 7], stepMs: 120, duration: 0.18, filter: 2200, volume: 0.25 })] } }),
        tier: step({ visual: { mode: "add", layers: [L({ kind: "ring", colors: ["#00f0ff"], count: 1, speed: 1.4 })], glow: "#ff2bd6" },
          sound: { mode: "replace", layers: [S({ wave: "square", notes: [0, 12], stepMs: 60, duration: 0.15, filter: 3000, volume: 0.25 })] } }),
        open: step({ visual: { mode: "add", layers: [L({ kind: "burst", colors: ["#00f0ff", "#ff2bd6", "#fffb00"], count: 140, shape: "square", speed: 1.6 }), L({ kind: "rain", colors: ["#00f0ff", "#ff2bd6"], count: 80, shape: "square", delayMs: 200 })], flash: "color", shake: 8 },
          sound: { mode: "add", layers: [S({ wave: "sawtooth", notes: [0, 4, 7, 12, 16, 19, 24], stepMs: 45, duration: 0.2, filter: 4000, volume: 0.22 })] } }),
        reveal: step({ minLevel: 2, visual: { mode: "add", layers: [L({ kind: "fountain", colors: ["#00f0ff", "#ff2bd6"], count: 70, shape: "square" })] } }),
      },
    }),
  },
  {
    id: "royal", name: "Royal gold",
    build: () => openingFxSchema.parse({
      tempo: 1.15,
      steps: {
        tap: step({ sound: { mode: "add", layers: [S({ wave: "triangle", notes: [-12, -5], stepMs: 0, duration: 1.2, attack: 0.05, volume: 0.35 })] } }),
        charge: step({ visual: { mode: "add", layers: [L({ kind: "embers", colors: ["#f5b301", "#fff3c4"], count: 50, shape: "star" })], glow: "#f5b301" } }),
        open: step({ visual: { mode: "add", layers: [L({ kind: "confetti", colors: ["#f5b301", "#ffd966", "#ffffff"], count: 160 }), L({ kind: "fountain", colors: ["#f5b301", "#fff3c4"], count: 80, shape: "star", repeat: 3, gapMs: 350 })], flash: "white", punch: 0.05 },
          sound: { mode: "add", layers: [S({ wave: "triangle", notes: [0, 4, 7, 12], stepMs: 0, duration: 2.2, attack: 0.08, volume: 0.3 }), S({ wave: "sine", notes: [12, 16, 19, 24, 28], stepMs: 110, duration: 1.1, volume: 0.25, delayMs: 300 })] } }),
        reveal: step({ minLevel: 3, visual: { mode: "add", layers: [L({ kind: "burst", colors: ["#f5b301", "#ffffff"], count: 90, shape: "star", speed: 1.3 })] } }),
      },
    }),
  },
  {
    id: "hearts", name: "Sweet hearts",
    build: () => openingFxSchema.parse({
      steps: {
        charge: step({ visual: { mode: "add", layers: [L({ kind: "implode", colors: ["#ff4d8d", "#ffb3cf"], count: 30, shape: "heart", size: 1.6 })], glow: "#ff4d8d" } }),
        open: step({ visual: { mode: "replace", layers: [L({ kind: "burst", colors: ["#ff4d8d", "#ffb3cf", "#ffffff"], count: 90, shape: "heart", size: 1.8 }), L({ kind: "rain", colors: ["#ff4d8d", "#ffb3cf"], count: 60, shape: "heart", size: 1.5, delayMs: 250 })], flash: "color", shake: 4, punch: 0.03, vibrate: 60 },
          sound: { mode: "add", layers: [S({ wave: "sine", notes: [7, 12, 16, 19], stepMs: 90, duration: 0.8, volume: 0.35 })] } }),
        reveal: step({ visual: { mode: "add", layers: [L({ kind: "fountain", colors: ["#ff4d8d", "#ffffff"], count: 40, shape: "heart", size: 1.4 })] } }),
        complete: step({ visual: { mode: "add", layers: [L({ kind: "rain", shape: "emoji", emoji: "💖", count: 50, size: 2 })] } }),
      },
    }),
  },
  {
    id: "glitch", name: "Glitch",
    build: () => openingFxSchema.parse({
      tempo: 0.75,
      steps: {
        charge: step({ sound: { mode: "replace", layers: [S({ wave: "noise", notes: [0], duration: 1.2, attack: 0.6, filter: 600, volume: 0.35 }), S({ wave: "sawtooth", notes: [-24], duration: 1.2, glide: 12, filter: 900, volume: 0.25 })] } }),
        suspense: step({ visual: { mode: "add", shake: 6 }, sound: { mode: "replace", layers: [S({ wave: "square", notes: [-24, -24, -24], stepMs: 140, duration: 0.06, filter: 400, volume: 0.5 })] } }),
        open: step({ visual: { mode: "replace", layers: [L({ kind: "burst", colors: ["#39ff14", "#ffffff"], count: 120, shape: "square", size: 0.7, speed: 2 }), L({ kind: "ring", colors: ["#39ff14"], count: 1, repeat: 4, gapMs: 90 })], flash: "white", shake: 14, punch: 0.06, vibrate: 120 },
          sound: { mode: "replace", layers: [S({ wave: "noise", notes: [0], duration: 0.4, filter: 3000, volume: 0.5 }), S({ wave: "square", notes: [24, 12, 0, -12], stepMs: 35, duration: 0.08, filter: 5000, volume: 0.3 })] } }),
      },
    }),
  },
  {
    id: "zen", name: "Zen (soft)",
    build: () => openingFxSchema.parse({
      tempo: 1.3,
      steps: Object.fromEntries(FX_STEPS.map((s) => [s, step({ visual: { mode: s === "open" || s === "reveal" ? "add" : "default", layers: s === "open" ? [L({ kind: "embers", colors: ["#a7f3d0", "#ffffff"], count: 40, speed: 0.6 })] : [] }, sound: { mode: s === "tier" || s === "suspense" ? "none" : "default" } })])),
    }),
  },
];
