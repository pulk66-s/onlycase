import { describe, expect, it } from "vitest";
import { AGE_COOKIE, AGE_COOKIE_MAX_AGE, ageConfirmed, ageCookie, needsAgeGate } from "./age-gate";
import { FLAGS } from "./flags";

describe("age gate", () => {
  it("is a new flag, off by default", () => {
    expect(FLAGS.ageGate.default).toBe(false);
  });

  it("is shown only to a visitor who is not signed in and has not confirmed, while the flag is on", () => {
    const visitor = { enabled: true, signedIn: false, cookieValue: undefined };
    expect(needsAgeGate(visitor)).toBe(true);
    expect(needsAgeGate({ ...visitor, enabled: false })).toBe(false);
    expect(needsAgeGate({ ...visitor, signedIn: true })).toBe(false);
    expect(needsAgeGate({ ...visitor, cookieValue: "18" })).toBe(false);
    // Anything else in the cookie is not an answer.
    expect(needsAgeGate({ ...visitor, cookieValue: "" })).toBe(true);
    expect(needsAgeGate({ ...visitor, cookieValue: "no" })).toBe(true);
    expect(needsAgeGate({ ...visitor, cookieValue: null })).toBe(true);
  });

  it("remembers the answer in a site-wide cookie for a year, which it reads back", () => {
    const c = ageCookie(true);
    expect(c).toBe(`${AGE_COOKIE}=18; Path=/; Max-Age=${AGE_COOKIE_MAX_AGE}; SameSite=Lax; Secure`);
    expect(AGE_COOKIE_MAX_AGE).toBe(31_536_000);
    expect(ageCookie(false)).not.toContain("Secure");
    expect(ageConfirmed(c.split(";")[0].split("=")[1])).toBe(true);
  });
});
