/**
 * Golden vectors for the Rust port of the draw engine, computed by the TypeScript code itself.
 * Run from the repository root: `npx tsx rust/tools/gen-golden.ts` (rewrites rust/crates/draw-engine/tests/golden.json).
 * The Rust tests (rust/crates/draw-engine/tests/golden.rs) must give exactly the same numbers.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { caseCraftCost, drawConfigSchema, type DrawConfig, type ShardConfig } from "../../src/lib/draw/config";
import { EMPTY_PITY, legendaryChance, nextPity, pickPhoto, rollRarity, simulate, type Pity } from "../../src/lib/draw/engine";
import { deriveServerSeed, drawFloats, hashSeed } from "../../src/lib/draw/fairness";
import { FOIL_CHANCE, isFoil, spareFoils, spareRegular } from "../../src/lib/draw/foil";
import { defaultRates, fxLevel } from "../../src/lib/rarity";

function mulberry(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ZERO_KEY = "0".repeat(64);

const configs: Record<string, DrawConfig> = {
  default: { rates: [0.6, 0.25, 0.1, 0.04, 0.01], pity: { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 } },
  three: { rates: [0.7, 0.2, 0.1], pity: { softStart: 40, softStep: 0.1, hard: 50, rareEvery: 8, rareFrom: 1 } },
  twoDisabled: { rates: [0.8, 0.2], pity: { softStart: 40, softStep: 0.1, hard: 1_000_000, rareEvery: 1_000_000, rareFrom: 1 } },
  seven: { rates: defaultRates(7), pity: { softStart: 20, softStep: 0.15, hard: 30, rareEvery: 5, rareFrom: 3 } },
};
for (const [name, cfg] of Object.entries(configs)) {
  if (!drawConfigSchema.safeParse(cfg).success) throw new Error(`config ${name} is invalid`);
}

const shardConfigs: Record<string, ShardConfig> = {
  default: { perDuplicate: [1, 3, 10, 30, 100] },
  zeros: { perDuplicate: [0, 0, 0, 0, 0] },
  two: { perDuplicate: [1, 2] },
  ladder: { perDuplicate: [1, 3, 10, 30, 100, 300, 1000] },
};

const fairness = [];
for (const serverSeed of ["seed", ZERO_KEY, deriveServerSeed(ZERO_KEY, "salt-1")]) {
  for (const clientSeed of ["test-seed", "a", "Z_-9"]) {
    for (const nonce of [0, 1, 2, 9, 10, 99, 1000, 123_456_789]) {
      const [u1, u2, u3] = drawFloats(serverSeed, clientSeed, nonce);
      fairness.push({ serverSeed, clientSeed, nonce, u1, u2, u3 });
    }
  }
}

const derive = [];
for (const masterKey of [ZERO_KEY, "0123456789abcdef".repeat(4)]) {
  for (const salt of ["salt-1", "a".repeat(64), ""]) {
    const seed = deriveServerSeed(masterKey, salt);
    derive.push({ masterKey, salt, seed, hash: hashSeed(seed) });
  }
}

const pities: Pity[] = [
  [0, 0], [74, 0], [75, 0], [80, 3], [89, 0], [0, 9], [0, 7], [10, 4], [49, 0], [40, 7], [19, 4], [25, 2], [29, 0],
].map(([sinceLegendary, sinceRare]) => ({ sinceLegendary, sinceRare }));
const rng = mulberry(42);
const us = [0, 0.0099, 0.01, 0.011, 0.5, 0.7, 0.9, 0.99, 0.999999999, ...Array.from({ length: 64 }, rng)];
const rolls = [];
for (const [config, cfg] of Object.entries(configs)) {
  for (const pity of pities) {
    for (const u of us) rolls.push({ config, pity, u, chance: legendaryChance(pity, cfg), rarity: rollRarity(u, pity, cfg) });
  }
}

const craftCosts = [];
for (const [config, cfg] of Object.entries(configs)) {
  for (const [shards, shardCfg] of Object.entries(shardConfigs)) craftCosts.push({ config, shards, cost: caseCraftCost(cfg, shardCfg) });
}

/** What fulfilment computes for a run of openings: rarity from u1 and the pity, photo from u2 and the collection. */
function sequence(config: string, rarityOfPhoto: number[], draws: number) {
  const cfg = configs[config];
  const photos = rarityOfPhoto.map((rarity, i) => ({ id: `p${i + 1}`, rarity }));
  const serverSeed = deriveServerSeed(ZERO_KEY, `salt-${config}`);
  const clientSeed = "test-seed";
  const owned = new Set<string>();
  let pity = EMPTY_PITY;
  const steps = [];
  for (let nonce = 0; nonce < draws; nonce++) {
    const [u1, u2, u3] = drawFloats(serverSeed, clientSeed, nonce);
    const rarity = rollRarity(u1, pity, cfg);
    const photo = pickPhoto(u2, photos.filter((p) => p.rarity === rarity), owned);
    const isNew = !owned.has(photo.id);
    owned.add(photo.id);
    steps.push({ nonce, rarity, photoId: photo.id, isNew, foil: isFoil(u3, FOIL_CHANCE), pityBefore: pity });
    pity = nextPity(pity, rarity, cfg);
  }
  return { config, serverSeed, clientSeed, photos, steps };
}
const DEMO_RARITIES = [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 3, 3, 4];
const sequences = [sequence("default", DEMO_RARITIES, 300), sequence("three", [0, 0, 0, 1, 1, 2], 120)];

const simulations = Object.entries(configs).map(([config, cfg]) => {
  const sim = simulate(cfg, 200_000, mulberry(1));
  return { config, draws: sim.draws, counts: sim.counts, gapsSum: sim.legendaryGaps.reduce((a, b) => a + b, 0), gapsMax: Math.max(...sim.legendaryGaps) };
});

const validations = [
  configs.default,
  { ...configs.default, rates: [0.6, 0.25, 0.1, 0.04, 0.02] },
  { ...configs.default, pity: { ...configs.default.pity, hard: 75 } },
  { rates: [0.9, 0.1], pity: { softStart: 40, softStep: 0.1, hard: 50, rareEvery: 5, rareFrom: 1 } },
  { rates: [0.9, 0.1], pity: { softStart: 40, softStep: 0.1, hard: 50, rareEvery: 1_000_000, rareFrom: 1 } },
  { rates: [1], pity: configs.default.pity },
  { ...configs.default, pity: { ...configs.default.pity, softStep: 0 } },
  { ...configs.default, pity: { ...configs.default.pity, softStart: 0, hard: 5 } },
  { ...configs.default, pity: { ...configs.default.pity, rareFrom: 0 } },
  { ...configs.default, pity: { ...configs.default.pity, rareFrom: 4 } },
  { ...configs.default, rates: [0.6, 0.25, 0.1, -0.04, 0.09] },
  configs.seven,
].map((config) => ({ config, valid: drawConfigSchema.safeParse(config).success }));

const fxLevels = [];
for (let count = 1; count <= 7; count++) for (let index = 0; index < count; index++) fxLevels.push({ index, count, level: fxLevel(index, count) });

const out = fileURLToPath(new URL("../crates/draw-engine/tests/golden.json", import.meta.url));
/** Spare copies (regular and foil) for every holding up to 6 copies. */
const spares = [];
for (let quantity = 0; quantity <= 6; quantity++) {
  for (let foils = 0; foils <= quantity; foils++) spares.push({ quantity, foils, regular: spareRegular(quantity, foils), foil: spareFoils(quantity, foils) });
}

writeFileSync(out, JSON.stringify({ configs, shardConfigs, fairness, derive, rolls, craftCosts, sequences, simulations, validations, fxLevels, foilChance: FOIL_CHANCE, spares }) + "\n");
console.log(`wrote ${out}: ${fairness.length} fairness, ${rolls.length} rolls, ${sequences.reduce((n, s) => n + s.steps.length, 0)} sequence steps`);
