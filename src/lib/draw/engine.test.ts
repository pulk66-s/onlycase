import { describe, expect, it } from "vitest";
import {
  COMMON,
  DEFAULT_DRAW_CONFIG as cfg,
  drawConfigSchema,
  EPIC,
  LEGENDARY,
  RARE,
  UNCOMMON,
  type DrawConfig,
} from "./config";
import { EMPTY_PITY, legendaryChance, nextPity, pickPhoto, rollRarity, simulate } from "./engine";
import { drawFloats, hashSeed } from "./fairness";

const pity = (sinceLegendary: number, sinceRare = 0) => ({ sinceLegendary, sinceRare });

describe("legendaryChance", () => {
  it("vaut le taux de base avant la pitié douce", () => {
    expect(legendaryChance(pity(0), cfg)).toBe(0.01);
    expect(legendaryChance(pity(cfg.pity.softStart - 1), cfg)).toBe(0.01);
  });

  it("augmente de softStep par ouverture en pitié douce", () => {
    expect(legendaryChance(pity(cfg.pity.softStart), cfg)).toBeCloseTo(0.07);
    expect(legendaryChance(pity(cfg.pity.softStart + 1), cfg)).toBeCloseTo(0.13);
  });

  it("vaut 1 à la pitié dure", () => {
    expect(legendaryChance(pity(cfg.pity.hard - 1), cfg)).toBe(1);
  });
});

describe("rollRarity", () => {
  it("découpe [0, 1) selon les taux de base", () => {
    expect(rollRarity(0, EMPTY_PITY, cfg)).toBe(LEGENDARY);
    expect(rollRarity(0.0099, EMPTY_PITY, cfg)).toBe(LEGENDARY);
    expect(rollRarity(0.011, EMPTY_PITY, cfg)).toBe(COMMON);
    expect(rollRarity(0.5, EMPTY_PITY, cfg)).toBe(COMMON);
    expect(rollRarity(0.7, EMPTY_PITY, cfg)).toBe(UNCOMMON);
    expect(rollRarity(0.9, EMPTY_PITY, cfg)).toBe(RARE);
    expect(rollRarity(0.99, EMPTY_PITY, cfg)).toBe(EPIC);
    expect(rollRarity(0.9999999, EMPTY_PITY, cfg)).toBe(EPIC);
  });

  it("donne toujours un légendaire à la pitié dure", () => {
    for (const u of [0, 0.5, 0.999999]) expect(rollRarity(u, pity(cfg.pity.hard - 1), cfg)).toBe(LEGENDARY);
  });

  it("donne Rare ou Épique quand la garantie Rare+ tombe", () => {
    const p = pity(0, cfg.pity.rareEvery - 1);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) seen.add(rollRarity((i + 0.5) / 2000, p, cfg));
    expect([...seen].sort()).toEqual([RARE, EPIC, LEGENDARY]);
  });
});

describe("nextPity", () => {
  it("remet les compteurs à zéro selon la rareté", () => {
    expect(nextPity(pity(10, 5), COMMON)).toEqual(pity(11, 6));
    expect(nextPity(pity(10, 5), RARE)).toEqual(pity(11, 0));
    expect(nextPity(pity(10, 5), EPIC)).toEqual(pity(11, 0));
    expect(nextPity(pity(10, 5), LEGENDARY)).toEqual(pity(0, 0));
  });
});

describe("simulate (taux réels avec pitié)", () => {
  const sim = simulate(cfg, 400_000, mulberry(1));
  const rate = (r: number) => sim.counts[r] / sim.draws;

  it("respecte la pitié dure et la garantie Rare+", () => {
    expect(Math.max(...sim.legendaryGaps)).toBeLessThanOrEqual(cfg.pity.hard);
    let run = 0, maxRun = 0;
    let p = EMPTY_PITY;
    const rng = mulberry(2);
    for (let i = 0; i < 100_000; i++) {
      const r = rollRarity(rng(), p, cfg);
      run = r >= RARE ? 0 : run + 1;
      maxRun = Math.max(maxRun, run);
      p = nextPity(p, r);
    }
    expect(maxRun).toBeLessThan(cfg.pity.rareEvery);
  });

  it("donne les taux attendus pour la config par défaut", () => {
    // Valeurs mesurées sur 3 millions de tirages : 1,81 % légendaire, ~5 % épique.
    expect(rate(LEGENDARY)).toBeGreaterThan(0.0170);
    expect(rate(LEGENDARY)).toBeLessThan(0.0192);
    expect(rate(EPIC)).toBeGreaterThan(0.047);
    expect(rate(EPIC)).toBeLessThan(0.052);
  });
});

describe("pickPhoto", () => {
  const pool = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("privilégie les photos manquantes", () => {
    const owned = new Set(["a", "c"]);
    for (const u of [0, 0.5, 0.99]) expect(pickPhoto(u, pool, owned).id).toBe("b");
  });

  it("retombe sur tout le pool quand tout est possédé", () => {
    const owned = new Set(["a", "b", "c"]);
    expect(pickPhoto(0, pool, owned).id).toBe("a");
    expect(pickPhoto(0.99, pool, owned).id).toBe("c");
  });
});

describe("drawConfigSchema", () => {
  const bad = (patch: Partial<DrawConfig>) => drawConfigSchema.safeParse({ ...cfg, ...patch }).success;

  it("accepte la config par défaut", () => expect(drawConfigSchema.safeParse(cfg).success).toBe(true));
  it("refuse des taux dont la somme ≠ 1", () => expect(bad({ rates: [0.6, 0.25, 0.1, 0.04, 0.02] })).toBe(false));
  it("refuse hard ≤ softStart", () => expect(bad({ pity: { ...cfg.pity, hard: 75 } })).toBe(false));
});

describe("fairness", () => {
  it("est déterministe et dépend de chaque entrée", () => {
    const a = drawFloats("seed", "client", 0);
    expect(drawFloats("seed", "client", 0)).toEqual(a);
    expect(drawFloats("seed", "client", 1)).not.toEqual(a);
    expect(drawFloats("seed", "other", 0)).not.toEqual(a);
    expect(drawFloats("other", "client", 0)).not.toEqual(a);
    for (const u of a) expect(u >= 0 && u < 1).toBe(true);
  });

  it("hash SHA-256 en hexadécimal", () => {
    expect(hashSeed("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

function mulberry(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
