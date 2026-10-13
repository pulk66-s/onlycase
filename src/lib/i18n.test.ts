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
