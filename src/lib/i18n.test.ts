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
