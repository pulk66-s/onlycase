/**
 * Reference vectors for the Rust catalog crate, computed by the TypeScript code itself.
 * Run from the repository root: `npx tsx rust/tools/catalog-golden.ts`. It rewrites
 * rust/crates/catalog/tests/golden.json and rust/crates/catalog/src/emoji_table.rs.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { PITY_DISABLED } from "../../src/lib/draw/config";
import { MAX_TIERS, MIN_TIERS, DEFAULT_TIERS, defaultRates, shardConfigFromTiers, tierKey, type Tier } from "../../src/lib/rarity";
import { planIssue, priceError } from "../../src/lib/creator-rules";
import { customizedSteps, emptyOpeningFx, FX_THEMES, isDefaultFx, readOpeningFx } from "../../src/lib/opening-fx";
import { fillDays, trend } from "../../src/lib/dashboard";
import { placeholderSvg } from "../../src/lib/placeholder-art";
import { buildDrawConfig, caseIssues, suggestedConfig, type PityInput } from "../../src/server/creator";
import { pickRecommendations, scoreCandidate, type RecoCandidate } from "../../src/server/recommendations";
import { AppError } from "../../src/server/errors";

function mulberry(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry(7);
const int = (a: number, b: number) => a + Math.floor(rng() * (b - a + 1));

const attempt = <T>(f: () => T) => {
  try {
    return { ok: f() };
  } catch (e) {
    if (e instanceof AppError) return { err: { code: e.code, template: e.template, vars: e.vars ?? {} } };
    throw e;
  }
};

/* rarity helpers */
const rates = Array.from({ length: 8 }, (_, i) => ({ n: i + 1, rates: defaultRates(i + 1) }));
const labels = ["Common", "Super rare", "Épique", "  spaced  out ", "Ünïcödé ñ", "!!!", "", "a-b_c d", "x".repeat(30), "日本", "Rare", "RARE", "rare 2"];
const tierKeys = labels.flatMap((label) => [[], ["COMMON"], ["SUPER_RARE", "SUPER_RARE_2"], ["RARE", "RARE_2", "RARE_3"], ["RARITY"]].map((taken) => ({ label, taken, key: tierKey(label, taken) })));
const shardConfigs = [{ tiers: DEFAULT_TIERS, config: shardConfigFromTiers(DEFAULT_TIERS) }];

/* suggestedConfig over every presence pattern of 2..7 tiers */
const tiersOf = (n: number): Tier[] => Array.from({ length: n }, (_, i) => ({ key: `T${i}`, label: `T${i}`, color: "#000000", shards: i + 1 }));
const suggested: { n: number; counts: Record<string, number>; config: ReturnType<typeof suggestedConfig> }[] = [];
for (let n = MIN_TIERS; n <= MAX_TIERS; n++) {
  for (let mask = 0; mask < 1 << n; mask++) {
    const counts: Record<string, number> = {};
    for (let i = 0; i < n; i++) if (mask & (1 << i)) counts[`T${i}`] = 1 + (i % 3);
    suggested.push({ n, counts, config: suggestedConfig(tiersOf(n), counts) });
  }
}

/* buildDrawConfig, valid and invalid */
const builds: unknown[] = [];
const pities: PityInput[] = [
  { topHard: null, guaranteeEvery: null, guaranteeFrom: 1 }, { topHard: 90, guaranteeEvery: 10, guaranteeFrom: 2 }, { topHard: 12, guaranteeEvery: null, guaranteeFrom: 1 },
  { topHard: 10, guaranteeEvery: 2, guaranteeFrom: 1 }, { topHard: 1000, guaranteeEvery: 1000, guaranteeFrom: 3 }, { topHard: 9, guaranteeEvery: null, guaranteeFrom: 1 },
  { topHard: 1001, guaranteeEvery: null, guaranteeFrom: 1 }, { topHard: 50.5, guaranteeEvery: null, guaranteeFrom: 1 }, { topHard: null, guaranteeEvery: 1, guaranteeFrom: 1 },
  { topHard: null, guaranteeEvery: 1001, guaranteeFrom: 1 }, { topHard: 77, guaranteeEvery: 13, guaranteeFrom: 4 }, { topHard: null, guaranteeEvery: 10, guaranteeFrom: 0 },
  { topHard: 37, guaranteeEvery: 5, guaranteeFrom: 9 },
];
const rateSets = [[50, 50], [70, 20], [30, 70], [99.9, 0.1], [0.05, 99.95], [60, 25, 10, 4, 1], [60, 25, 10, 4, 1.005], [100, 0, 0, 0, 0], [-1, 101], [33.33, 33.33, 33.34], [33.333, 33.333, 33.333], [20, 20, 20, 20, 20, 0, 0], [10, 90]];
for (const r of rateSets) for (const p of pities) builds.push({ tiers: r.length, rates: r, pity: p, result: attempt(() => buildDrawConfig(r.length, r, p)) });
for (let i = 0; i < 200; i++) {
  const n = int(2, 7);
  const raw = Array.from({ length: n }, () => rng() * 10);
  const total = raw.reduce((a, b) => a + b, 0);
  const r = raw.map((x) => Math.round((x / total) * 10000) / 100);
  const p: PityInput = { topHard: rng() < 0.3 ? null : int(10, 300), guaranteeEvery: rng() < 0.3 ? null : int(2, 50), guaranteeFrom: int(1, n) };
  builds.push({ tiers: n, rates: r, pity: p, result: attempt(() => buildDrawConfig(n, r, p)) });
}
builds.push({ tiers: 3, rates: [50, 50], pity: pities[0], result: attempt(() => buildDrawConfig(3, [50, 50], pities[0])) });

/* caseIssues */
const issues = suggested.slice(0, 60).map((s, i) => {
  const tiers = tiersOf(s.n);
  const counts: Record<string, number> = {};
  for (let k = 0; k < s.n; k++) if ((i + k) % 3 === 0) counts[`T${k}`] = 1;
  return { n: s.n, counts, config: s.config, issues: caseIssues(tiers, counts, s.config) };
});
issues.push({ n: 2, counts: { T0: 3, T1: 1 }, config: { rates: [0.9995, 0.0005], pity: { softStart: 75, softStep: 0.06, hard: 90, rareEvery: PITY_DISABLED, rareFrom: 1 } }, issues: caseIssues(tiersOf(2), { T0: 3, T1: 1 }, { rates: [0.9995, 0.0005], pity: { softStart: 75, softStep: 0.06, hard: 90, rareEvery: PITY_DISABLED, rareFrom: 1 } }) });

/* prices and plans */
const prices: unknown[] = [];
for (const [a, b] of [[50, 400], [99, 495], [98, 900], [9999, 99990], [10000, 50000], [300, 3001], [300, 3000], [300, 1500], [300, 1499], [299, 2691], [300.5, 2000], [300, 2000.5]]) prices.push({ priceCents: a, bundlePriceCents: b, error: priceError(a, b) });
const plans: unknown[] = [];
for (const priceCents of [0, 98, 99, 19999, 20000, 500.5]) for (const intervalDays of [0, 1, 90, 91, 7.5]) for (const casesPerInterval of [0, 1, 30, 31]) plans.push({ priceCents, intervalDays, casesPerInterval, issue: planIssue({ priceCents, intervalDays, casesPerInterval }) });

/* opening effects */
const fxInputs: unknown[] = [
  null, undefined, {}, { version: 1 }, { version: 2 }, { tempo: 9 }, { tempo: "fast" }, { tempo: 0.6 }, { tempo: 1.6 }, { tempo: 0.59 },
  { steps: { reveal: { minLevel: 3 } } }, { steps: { reveal: { minLevel: 5 } } }, { steps: { reveal: { minLevel: 2.5 } } }, { steps: null }, { steps: { open: null } },
  { steps: { open: { visual: { layers: [{ kind: "burst", count: 5000 }] } } } },
  { steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", shape: "emoji", emoji: "buy now" }] } } } },
  { steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", shape: "emoji", emoji: "🔥" }] } } } },
  { steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", shape: "emoji", emoji: "👩🏽‍🚀" }] } } } },
  { steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", shape: "emoji", emoji: "🔥🔥🔥🔥🔥" }] } } } },
  { steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", shape: "emoji", emoji: "🔥🔥🔥🔥" }] } } } },
  { steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", shape: "emoji", emoji: "1#*" }] } } } },
  { steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", shape: "emoji", emoji: "" }] } } } },
  { steps: { open: { visual: { layers: Array(5).fill({ kind: "ring" }) } } } },
  { steps: { open: { visual: { layers: Array(4).fill({ kind: "ring" }) } } } },
  { steps: { open: { visual: { layers: [{ kind: "nope" }] } } } },
  { steps: { open: { visual: { layers: [{ kind: "rain", colors: ["#ABCDEF", "#123456", "#000000", "#ffffff"] }] } } } },
  { steps: { open: { visual: { layers: [{ kind: "rain", colors: ["#ABCDEF", "#123456", "#000000", "#ffffff", "#111111"] }] } } } },
  { steps: { open: { visual: { layers: [{ kind: "rain", colors: ["red"] }] } } } },
  { steps: { open: { visual: { glow: "#ff00ff", flash: "white", shake: 30, punch: 0.12, vibrate: 400 } } } },
  { steps: { open: { visual: { glow: null, vibrate: 401 } } } },
  { steps: { open: { visual: { punch: 0.13 } } } },
  { steps: { open: { visual: { flash: "black" } } } },
  { steps: { open: { sound: { mode: "replace", layers: [{ wave: "noise", notes: [36, -36], stepMs: 800, duration: 4, attack: 1.5, glide: -36, filter: 16000, volume: 1, delayMs: 3000 }] } } } },
  { steps: { open: { sound: { layers: [{ notes: [] }] } } } },
  { steps: { open: { sound: { layers: [{ notes: [37] }] } } } },
  { steps: { open: { sound: { layers: [{ notes: Array(9).fill(0) }] } } } },
  { steps: { open: { sound: { layers: [{ filter: 79 }] } } } },
  { steps: { open: { sound: { layers: [{ filter: 100.5 }] } } } },
  { steps: { tap: { minLevel: 4, visual: { mode: "none" }, sound: { mode: "none" } } }, extra: true },
  { steps: { open: { visual: { layers: [{ kind: "burst", count: 1, speed: 0.2, size: 0.5, delayMs: 0, repeat: 6, gapMs: 50 }, { kind: "ring", speed: 3, size: 4, delayMs: 3000, repeat: 1, gapMs: 1500 }] } } } },
  { steps: { open: { visual: { layers: [{ kind: "burst", gapMs: 49 }] } } } },
  { steps: { open: { visual: { layers: [{ kind: "burst", emoji: "🔥" }] } } } },
  "a string", 42, [], { tempo: null }, { version: "1" },
  ...FX_THEMES.map((th) => th.build()),
];
const fx = fxInputs.map((input) => {
  const out = readOpeningFx(input);
  return { input: input === undefined ? "__undefined__" : input, output: out, isDefault: out ? isDefaultFx(out) : null, customized: customizedSteps(out) };
});
const themes = FX_THEMES.map((th) => ({ id: th.id, fx: th.build() }));

/* dashboard */
const fills: unknown[] = [];
for (const now of ["2026-10-13T15:00:00.000Z", "2026-10-13T00:00:00.000Z", "2026-01-01T23:59:59.999Z", "2024-03-01T12:00:00.000Z"]) {
  for (const days of [1, 3, 7, 30]) {
    const rows = [{ day: new Date("2026-10-12T00:00:00Z"), value: 5 }, { day: new Date("2026-10-13T00:00:00Z"), value: 2 }, { day: new Date("2024-02-29T00:00:00Z"), value: 9 }];
    fills.push({ now, days, rows: rows.map((r) => ({ day: r.day.toISOString(), value: r.value })), out: fillDays(rows, days, new Date(now)) });
  }
}
const trends = [[150, 100], [50, 100], [10, 0], [0, 0], [0, 5], [7, 3]].map(([c, p]) => ({ current: c, previous: p, trend: trend(c, p) }));

/* recommendations */
const market = (handle: string, slug: string) => ({
  slug, name: slug, priceCents: 100, bundlePriceCents: 900,
  series: { slug: `s-${slug}`, title: slug, photoCount: 10, coverUrl: null },
  creator: { handle, displayName: handle }, tiers: [],
});
const cands: RecoCandidate[] = Array.from({ length: 60 }, (_, i) => ({
  market: market(`c${int(0, 5)}`, `d${i}`),
  ageDays: rng() < 0.3 ? rng() * 14 : rng() * 200,
  creatorOpenings: rng() < 0.5 ? 0 : int(1, 40),
  recentOpenings: rng() < 0.5 ? 0 : int(1, 60),
  owned: rng() < 0.6 ? 0 : int(0, 12),
  total: int(0, 12),
}));
const scores = cands.map((c) => ({ candidate: c, score: scoreCandidate(c) }));
const picks = [1, 3, 6, 10, 60].map((limit) => ({ limit, picked: pickRecommendations(cands, limit).map((p) => ({ slug: p.market.slug, reason: p.reason })) }));

/* placeholders and cover hue */
const placeholders: unknown[] = [];
for (let i = 0; i < 40; i++) for (const legendary of [false, true]) placeholders.push({ i, legendary, svg: placeholderSvg(i, legendary) });
const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const hues = ["golden-hour", "my-series-a1b2c3", "x", "", "日本-ab12cd", "émoji-🔥"].map((slug) => ({ slug, hue: hue(slug) }));

/* toFixed */
const fixed: unknown[] = [];
for (const x of [0.125, 1.005, 2.5, 0.0005, 0.9, 100, 99.99, 33.335, 1 / 3, 0.06, 0.9 / 13, 0.9 / 7, 0.9 / 15, 12345.6789, 0, 1e-7]) for (const d of [0, 1, 2, 3]) fixed.push({ x, digits: d, out: x.toFixed(d) });
for (let i = 0; i < 100; i++) {
  const x = rng() * 2;
  fixed.push({ x, digits: 3, out: x.toFixed(3) });
}

/* sharp: dimensions after resize(fit inside, withoutEnlargement) */
async function dims() {
  const sizes = [[60, 80], [1600, 2400], [1601, 2400], [3000, 3000], [4000, 1000], [1000, 4000], [2399, 1601], [421, 561], [999, 1333], [1234, 777], [5, 5000]];
  const boxes = { photo: [1600, 2400], cover: [1400, 1400], thumb: [420, 560], preview: [360, 480], attachment: [2400, 2400] } as const;
  const out: unknown[] = [];
  for (const [w, h] of sizes) {
    const img = await sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    for (const [box, [bw, bh]] of Object.entries(boxes)) {
      const m = await sharp(await sharp(img).resize({ width: bw, height: bh, fit: "inside", withoutEnlargement: true }).webp().toBuffer()).metadata();
      out.push({ width: w, height: h, box, outWidth: m.width, outHeight: m.height });
    }
  }
  return out;
}

/* emoji table: code points accepted one by one by the emoji regex of opening-fx */
function emojiRanges() {
  const re = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️)$/u;
  const ranges: [number, number][] = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    if (re.test(String.fromCodePoint(cp))) {
      const last = ranges[ranges.length - 1];
      if (last && last[1] === cp - 1) last[1] = cp;
      else ranges.push([cp, cp]);
    }
  }
  return ranges;
}

async function main() {
  const golden = { rates, tierKeys, shardConfigs, suggested, builds, issues, prices, plans, fx, themes, empty: emptyOpeningFx(), fills, trends, scores, picks, placeholders, hues, fixed, dims: await dims() };
  const out = fileURLToPath(new URL("../crates/catalog/tests/golden.json", import.meta.url));
  writeFileSync(out, JSON.stringify(golden) + "\n");
  const ranges = emojiRanges();
  const table = `//! Generated by rust/tools/catalog-golden.ts from Node's own Unicode tables: the code points accepted by the emoji
//! pattern of \`src/lib/opening-fx.ts\` (\\p{Extended_Pictographic}, \\p{Emoji_Component}, U+200D, U+FE0F). Do not edit.

pub const EMOJI_RANGES: &[(u32, u32)] = &[
${ranges.map(([a, b]) => `    (0x${a.toString(16)}, 0x${b.toString(16)}),`).join("\n")}
];
`;
  writeFileSync(fileURLToPath(new URL("../crates/catalog/src/emoji_table.rs", import.meta.url)), table);
  console.log(`wrote ${out}: ${builds.length} builds, ${suggested.length} suggested, ${fx.length} fx; ${ranges.length} emoji ranges`);
}

void main();
