import { describe, expect, it } from "vitest";
import { jurisdictionConfig, memberRulesFrom, normalizeCountry, rulesFor, STRICT_RULES, strictest } from "./jurisdiction";

const config = jurisdictionConfig({});

describe("rules by country", () => {
  it("gives the French rules to France, its overseas territories and an unknown country", () => {
    for (const c of ["FR", "fr", "RE", "NC", null, undefined, "", "XX", "T1", "france"]) expect(rulesFor(c, config)).toEqual(STRICT_RULES);
  });

  it("keeps the EU withdrawal waiver but drops the French-only rules in another EU country", () => {
    expect(rulesFor("PT", config)).toEqual({ ageCheck: "declared", withdrawalWaiver: true, frenchCancellation: false, paidDraws: true });
    expect(rulesFor("DE", config)).toEqual({ ageCheck: "verified", withdrawalWaiver: true, frenchCancellation: false, paidDraws: true });
  });

  it("drops everything French outside the EU, but keeps the age verification where a local law asks for it", () => {
    expect(rulesFor("BR", config)).toEqual({ ageCheck: "declared", withdrawalWaiver: false, frenchCancellation: false, paidDraws: true });
    expect(rulesFor("CH", config)).toEqual({ ageCheck: "declared", withdrawalWaiver: false, frenchCancellation: false, paidDraws: true });
    for (const c of ["US", "GB", "AU"]) expect(rulesFor(c, config).ageCheck).toBe("verified");
  });

  it("refuses paid draws in Belgium", () => {
    expect(rulesFor("BE", config)).toMatchObject({ paidDraws: false, withdrawalWaiver: true });
  });

  it("reads the country lists from the environment, France staying strict", () => {
    const custom = jurisdictionConfig({ JURISDICTION_VERIFIED_AGE: "br, xx ,", JURISDICTION_NO_PAID_DRAWS: "NL" });
    expect(rulesFor("BR", custom).ageCheck).toBe("verified");
    expect(rulesFor("US", custom).ageCheck).toBe("declared");
    expect(rulesFor("NL", custom).paidDraws).toBe(false);
    expect(rulesFor("BE", custom).paidDraws).toBe(true);
    expect(rulesFor("FR", jurisdictionConfig({ JURISDICTION_VERIFIED_AGE: "BR" }))).toEqual(STRICT_RULES);
  });

  it("applies the strictest of the first and the last country", () => {
    expect(memberRulesFrom({ firstCountry: "FR", lastCountry: "BR" }, config)).toEqual(STRICT_RULES);
    expect(memberRulesFrom({ firstCountry: "BR", lastCountry: null }, config)).toEqual(STRICT_RULES);
    expect(memberRulesFrom({ firstCountry: "BR", lastCountry: "BE" }, config)).toEqual({ ageCheck: "declared", withdrawalWaiver: true, frenchCancellation: false, paidDraws: false });
    expect(strictest(rulesFor("BR", config), rulesFor("CH", config))).toEqual(rulesFor("BR", config));
  });

  it("normalizes country codes", () => {
    expect(normalizeCountry(" br ")).toBe("BR");
    expect(normalizeCountry("ZZ")).toBeNull();
    expect(normalizeCountry("BRA")).toBeNull();
  });
});
