import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cookieLocale, HAS_GATED_LOCALES, localesEnabledBy, localizedPath, LOCALES, memberLocale, negotiateLocale, resolveLocale, splitLocalePrefix, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { LOCALE_REGISTRY, SOURCE_LOCALE } from "@/i18n/locales";
import { localeOfHeaders } from "@/i18n/request";
import { DICTIONARIES, plural, PLURAL_SEPARATOR, translate, translator } from "@/i18n/translate";
import { legalTextLocale, termsOutdated, termsVersionFor, TERMS_VERSIONS } from "@/lib/legal/company";
import { localeHref } from "@/lib/public-paths";
import { i18nFiles } from "../../rust/tools/i18n-files";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** Every language with a dictionary: the offered ones and those planned behind a flag. */
const TRANSLATED = LOCALES.filter((l) => l !== SOURCE_LOCALE);
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
/** A category-specific key (`"{n} missing|one"`) stands for its English text. */
const englishOf = (key: string) => key.replace(/\|(zero|one|two|few|many|other)$/, "");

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

describe("plurals", () => {
  const photos = { one: "{n} photo", other: "{n} photos" };
  it("follow each language's rules: French puts 0 in the singular", () => {
    expect([0, 1, 2].map((n) => plural("en", n, photos))).toEqual(["0 photos", "1 photo", "2 photos"]);
    expect([0, 1, 2].map((n) => plural("fr", n, photos))).toEqual(["0 photo", "1 photo", "2 photos"]);
    expect([0, 1, 2].map((n) => plural("es", n, photos))).toEqual(["0 fotos", "1 foto", "2 fotos"]);
  });
  it("use the category-specific entry when English has a single form", () => {
    expect([1, 3].map((n) => translator("fr").plural(n, "{n} missing"))).toEqual(["1 manquante", "3 manquantes"]);
    expect(translator("en").plural(3, "{n} missing")).toBe("3 missing");
  });
  it("keep a `one` form that spells out the 1 for 1 only", () => {
    const comments = { one: "1 comment", other: "{n} comments" };
    expect([0, 1, 4].map((n) => plural("fr", n, comments))).toEqual(["0 commentaires", "1 commentaire", "4 commentaires"]);
  });
  it("fill other placeholders, and fall back to the English form English would use", () => {
    expect(plural("fr", 2, { one: "add {n} more photo (at least {min})", other: "add {n} more photos (at least {min})" }, { min: 5 })).toBe("ajoutez encore 2 photos (au moins 5)");
    expect(plural("fr", 0, { one: "{n} untranslated thing", other: "{n} untranslated things" })).toBe("0 untranslated things");
  });
});

describe("locale registry", () => {
  it("keeps English as the source and default, French always on, and Spanish behind its flag", () => {
    expect(LOCALE_REGISTRY.map((l) => [l.code, l.tag, l.prefix])).toEqual([["en", "en-GB", ""], ["fr", "fr-FR", "/fr"], ["es", "es-ES", "/es"]]);
    expect(STATIC_LOCALES).toEqual(["en", "fr"]);
    expect(HAS_GATED_LOCALES).toBe(true);
    expect(localesEnabledBy({})).toEqual(["en", "fr"]);
    expect(localesEnabledBy({ lang_es: true })).toEqual(["en", "fr", "es"]);
    expect(LOCALE_REGISTRY.find((l) => l.code === "es")).toMatchObject({ enabled: { flag: "lang_es" }, legalValidated: false, ogLocale: "es_ES" });
  });
  it("gives each language a unique code and prefix, the source language none", () => {
    expect(new Set(LOCALE_REGISTRY.map((l) => l.code)).size).toBe(LOCALE_REGISTRY.length);
    expect(new Set(LOCALE_REGISTRY.map((l) => l.prefix)).size).toBe(LOCALE_REGISTRY.length);
    for (const l of LOCALE_REGISTRY) expect(l.prefix).toBe(l.code === SOURCE_LOCALE ? "" : `/${l.code}`);
  });
  it("maps public paths to and from their prefix", () => {
    expect([localizedPath("fr", "/"), localizedPath("fr", "/aide"), localizedPath("en", "/aide")]).toEqual(["/fr", "/fr/aide", "/aide"]);
    expect(splitLocalePrefix("/fr/legal/cgu")).toEqual({ locale: "fr", path: "/legal/cgu" });
    expect(splitLocalePrefix("/fr")).toEqual({ locale: "fr", path: "/" });
    expect(splitLocalePrefix("/fresh")).toEqual({ locale: null, path: "/fresh" });
    expect([localeHref("fr", "/#auth"), localeHref("fr", "/creators/lena"), localeHref("fr", "/demo"), localeHref("en", "/aide")]).toEqual(["/fr#auth", "/fr/creators/lena", "/demo", "/aide"]);
  });
});

describe("language detection", () => {
  it("negotiates Accept-Language by q-value and base language, among the offered languages only", () => {
    expect(negotiateLocale("fr-CH, fr;q=0.9, en;q=0.8")).toBe("fr");
    expect(negotiateLocale("en-US,en;q=0.9,fr;q=0.8")).toBe("en");
    expect(negotiateLocale("de-DE, fr;q=0.5")).toBe("fr");
    expect(negotiateLocale("en;q=0.5, fr;q=0.6")).toBe("fr");
    expect(negotiateLocale("fr;q=0")).toBeNull();
    // q=0 (any number of zero decimals) means "not acceptable", like the bare-path rewrites read it.
    for (const h of ["fr;q=0.0", "fr-FR;q=0.000", "FR; Q = 0. "]) expect(negotiateLocale(h), h).toBeNull();
    expect(negotiateLocale("fr;q=0, en;q=0.1")).toBe("en");
    expect(negotiateLocale("de, *")).toBeNull();
    expect(negotiateLocale("fr, en", ["en"])).toBe("en");
    // Spanish only once its flag is on.
    expect(negotiateLocale("es-ES, es;q=0.9")).toBeNull();
    expect(negotiateLocale("es-ES, fr;q=0.5")).toBe("fr");
    expect(negotiateLocale("es-MX, en;q=0.5", ["en", "fr", "es"])).toBe("es");
  });
  it("prefers the cookie, then the browser, then English", () => {
    expect(resolveLocale("en", "fr")).toBe("en");
    expect(resolveLocale(null, "fr")).toBe("fr");
    expect(resolveLocale("de", "fr")).toBe("fr");
    expect(resolveLocale("fr", null, ["en"])).toBe("en");
    expect(resolveLocale(null, null)).toBe("en");
    expect(resolveLocale("es", "es")).toBe("en");
    expect(resolveLocale("es", "fr", ["en", "fr", "es"])).toBe("es");
    expect(cookieLocale("a=1; oc_locale=fr")).toBe("fr");
  });
  it("gives a member without a usable cookie their browser's language, else their account's", () => {
    expect(memberLocale("fr-FR", "en")).toBe("fr");
    expect(memberLocale("de", "fr")).toBe("fr");
    expect(memberLocale(null, "xx")).toBe("en");
    expect(memberLocale("fr", "en", ["en"])).toBe("en");
  });
  it("leaves signed-in members on their cookie, or English without one", () => {
    expect(localeOfHeaders(null, "fr")).toBe("fr");
    expect(localeOfHeaders("oc_session=x", "fr")).toBe("en");
    expect(localeOfHeaders("oc_session=x; oc_locale=fr", "en")).toBe("fr");
  });
});

describe("legal texts per language", () => {
  it("are read and accepted in the member's language, the French ones standing in for an unvalidated translation", () => {
    expect([legalTextLocale("en"), legalTextLocale("fr"), legalTextLocale("es")]).toEqual(["en", "fr", "fr"]);
    expect(termsVersionFor("es")).toBe(TERMS_VERSIONS.fr);
    expect(termsVersionFor("fr")).toBe(TERMS_VERSIONS.fr);
    expect(termsVersionFor("xx")).toBe(TERMS_VERSIONS.en);
  });
  it("ask a member again only when their language's version is newer than the one they accepted", () => {
    expect(termsOutdated(null, "fr")).toBe(true);
    expect(termsOutdated("2026-01-01", "fr")).toBe(true);
    expect(termsOutdated(TERMS_VERSIONS.fr, "fr")).toBe(false);
    expect(termsOutdated("2099-01-01", "en")).toBe(false);
  });
  it("match the Rust table (economy::company::TERMS_VERSIONS)", () => {
    const rust = readFileSync(join(ROOT, "rust/crates/economy/src/company.rs"), "utf8");
    const table = /pub const TERMS_VERSIONS: &\[\(&str, &str\)\] = &\[(.*)\];/.exec(rust)![1];
    expect(Object.fromEntries([...table.matchAll(/\("(\w+)", "([\d-]+)"\)/g)].map((m) => [m[1], m[2]]))).toEqual(TERMS_VERSIONS);
  });
});

describe("dictionaries", () => {
  it("exist for every language but English, offered or planned", () => {
    for (const l of TRANSLATED) expect(Object.keys(DICTIONARIES[l]).length, l).toBeGreaterThan(0);
  });

  it("keep the same {placeholders} as their English key, in every file", () => {
    const wrong: string[] = [];
    for (const l of TRANSLATED) {
      for (const [key, text] of Object.entries(DICTIONARIES[l])) {
        if (placeholders(text).join() !== placeholders(englishOf(key)).join()) wrong.push(`${l}: ${key} → ${text}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  /**
   * Keys a language may lack for now (the English text shows instead). Empty: every language is complete. A language
   * added behind its flag lists here what it has not translated yet, so the gap is explicit and shrinks.
   */
  const MISSING_ALLOWED: Partial<Record<Locale, string[]>> = {};

  it("have every key of the others: a key missing from a language fails, unless allowed above", () => {
    const all = new Set(TRANSLATED.flatMap((l) => Object.keys(DICTIONARIES[l])));
    const missing = TRANSLATED.flatMap((l) => [...all].filter((k) => !(k in DICTIONARIES[l]) && !MISSING_ALLOWED[l]?.includes(k)).map((k) => `${l}: ${k}`));
    expect(missing).toEqual([]);
  });

  it("translate every text the code passes to t(), t.plural() or translate() as a literal", () => {
    const str = String.raw`"((?:[^"\\\n]|\\.)*)"`;
    const patterns = [
      new RegExp(String.raw`\bt\(\s*` + str, "g"),
      new RegExp(String.raw`\btranslate\(\s*\w+,\s*` + str, "g"),
      new RegExp(String.raw`\.plural\([^,()]+(?:\([^()]*\))?,\s*\{\s*one:\s*` + str + String.raw`,\s*other:\s*` + str, "g"),
    ];
    const single = new RegExp(String.raw`\.plural\([^,()]+(?:\([^()]*\))?,\s*` + str, "g");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) { if (e !== "generated" && e !== "i18n") walk(p); }
        else if (/\.tsx?$/.test(e) && !/\.test\.tsx?$/.test(e)) files.push(p);
      }
    };
    walk(join(ROOT, "src"));
    const used = new Set<string>();
    for (const f of files) {
      const s = readFileSync(f, "utf8");
      for (const re of patterns) for (const m of s.matchAll(re)) for (const raw of m.slice(1)) used.add(JSON.parse(`"${raw}"`));
      // A single English form needs its category-specific singular in a language that has one.
      for (const m of s.matchAll(single)) {
        const key = JSON.parse(`"${m[1]}"`) as string;
        used.add(key).add(`${key}${PLURAL_SEPARATOR}one`);
      }
    }
    expect(used.size).toBeGreaterThan(1500);
    const missing = TRANSLATED.flatMap((l) => [...used].filter((k) => !(k in DICTIONARIES[l]) && !MISSING_ALLOWED[l]?.includes(k)).map((k) => `${l}: ${k}`));
    expect(missing).toEqual([]);
  });

  /** Keys translated differently by two areas before this guard existed; the last file spread in fr/index.ts wins. */
  const KNOWN = new Set([
    "Terms of Sale", "Terms of Use", "Actual rate with pity", "Weekly spending limit reached.", "The bundle of 10 cannot cost more than 10 single openings.",
    "Unwanted sexual content or requests", "beta access requests", "Declined", "Withdrawn",
  ]);
  it("never give one English key two different translations (a later file would silently override the other)", async () => {
    const clashes: string[] = [];
    for (const l of TRANSLATED) {
      const dir = join(ROOT, "src/i18n", l);
      const first = new Map<string, [string, string]>();
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "index.ts").sort()) {
        const dict = (await import(`../i18n/${l}/${file.replace(/\.ts$/, "")}.ts`)).default as Record<string, string>;
        for (const [en, text] of Object.entries(dict)) {
          const prev = first.get(en);
          if (!prev) first.set(en, [file, text]);
          else if (prev[1] !== text && !KNOWN.has(en)) clashes.push(`${l}: ${en}: ${prev[0]} « ${prev[1]} » / ${file} « ${text} »`);
        }
      }
    }
    expect(clashes).toEqual([]);
  });
});

describe("Rust i18n files", () => {
  it("are up to date with src/i18n (else run `npx tsx rust/tools/export-i18n.ts`)", () => {
    const stale = Object.entries(i18nFiles()).filter(([name, content]) => {
      try {
        return readFileSync(join(ROOT, "rust/crates/platform/src/i18n", name), "utf8") !== content;
      } catch {
        return true;
      }
    }).map(([name]) => name);
    expect(stale).toEqual([]);
  });
});
