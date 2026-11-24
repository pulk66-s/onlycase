import { describe, expect, it } from "vitest";
import { translate } from "@/i18n/translate";

describe("translate", () => {
  it("returns the English source text and fills placeholders", () => {
    expect(translate("en", "{n} photos", { n: 3 })).toBe("3 photos");
  });
  it("falls back to English for an untranslated key", () => {
    expect(translate("fr", "A key nobody translated {x}", { x: 1 })).toBe("A key nobody translated 1");
  });
  it("translates the mail templates", () => {
    expect(translate("fr", "Reset your OnlyCase password")).toBe("Réinitialisez votre mot de passe OnlyCase");
  });
});

describe("French server dictionary", () => {
  it("keeps the same {placeholders} as its English key", async () => {
    const { default: server } = await import("@/i18n/fr/server");
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [en, fr] of Object.entries(server)) expect({ en, vars: names(fr) }).toEqual({ en, vars: names(en) });
  });
});

describe("French dictionaries", () => {
  /** Keys translated differently by two areas before this guard existed; the last file spread in fr/index.ts wins. */
  const KNOWN = new Set([
    "Terms of Sale", "Terms of Use", "Actual rate with pity", "Weekly spending limit reached.", "The bundle of 10 cannot cost more than 10 single openings.",
    "Unwanted sexual content or requests", "beta access requests", "Declined", "Withdrawn",
  ]);
  it("never give one English key two different translations (a later file would silently override the other)", async () => {
    const { readdirSync } = await import("node:fs");
    const dir = new URL("../i18n/fr/", import.meta.url);
    const first = new Map<string, [string, string]>();
    const clashes: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "index.ts").sort()) {
      const dict = (await import(`../i18n/fr/${file.replace(/\.ts$/, "")}.ts`)).default as Record<string, string>;
      for (const [en, fr] of Object.entries(dict)) {
        const prev = first.get(en);
        if (!prev) first.set(en, [file, fr]);
        else if (prev[1] !== fr && !KNOWN.has(en)) clashes.push(`${en}: ${prev[0]} « ${prev[1]} » / ${file} « ${fr} »`);
      }
    }
    expect(clashes).toEqual([]);
  });
});
