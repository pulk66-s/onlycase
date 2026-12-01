import { LOCALE_REGISTRY, SOURCE_LOCALE, type LocaleDef } from "./locales";

/**
 * Language of the bare paths (`/`, `/aide`, `/demo`…), as `next.config.ts` `rewrites().beforeFiles` entries: every page
 * lives under `app/[lang]`, and a bare path is rewritten (never redirected) to the visitor's language.
 *
 * Done by Next's router rather than the proxy on purpose. A proxy (middleware) rewrite is only served in-process when
 * its URL has the server's own origin, and Next normalises `127.0.0.1` to `localhost` in it: with `HOSTNAME=127.0.0.1`
 * (production's standalone server) every proxy rewrite was proxied over HTTP to itself, which looped (308) or, behind
 * nginx's `X-Forwarded-Proto: https`, failed (500). A config rewrite is always internal.
 *
 * In order (the first that matches wins: a rewritten path starts with a language, which no source matches any more):
 * 1. the `oc_locale` cookie, when it names an offered language;
 * 2. no such cookie and no session (`oc_session`, a member keeps English until signing in copies `User.locale` into the
 *    cookie): the first offered language of `Accept-Language` not refused with `q=0` (q-values are not weighed
 *    otherwise). A session the server no longer knows has its cookie cleared by the next API call (`getCurrentUser`),
 *    so a signed-out visitor falls through to this rule again;
 * 3. English.
 *
 * Only languages offered whatever the flags (`enabled: true`) get rewrites: the config is read at build time, when
 * feature flags are not known. A language behind a flag is reachable only through its prefix, which the proxy 404s
 * while its flag is off. While it is on, the proxy redirects (never rewrites) the bare public pages of a visitor who chose
 * it (cookie) or whose browser asks for it to their prefix (`/aide` → `/es/aide`); its other app pages have no address
 * in that language and fall through to these rules (src/proxy.ts).
 *
 * Kept free of `@/` imports: next.config.ts loads it.
 */

/** The cookie holding the visitor's chosen language (`LOCALE_COOKIE`). */
const LOCALE_COOKIE = "oc_locale";
/** The session cookie (`SESSION_COOKIE` of src/server/auth.ts). */
const SESSION_COOKIE = "oc_session";

/**
 * First path segments that are not pages to localise: the API, Next's assets, and the generated metadata files (icons,
 * manifest, sitemap, robots, preview images), on top of every language prefix and any path with a dot (favicon.ico,
 * public files).
 */
export const NOT_PAGE_SEGMENTS = ["api", "_next", "icon", "apple-icon", "manifest", "sitemap", "robots", "opengraph-image"] as const;

type HasItem = { type: "cookie" | "header"; key: string; value?: string };
export type LocaleRewrite = { source: string; destination: string; has?: HasItem[]; missing?: HasItem[] };

const codes = (defs: readonly LocaleDef[]) => defs.map((l) => l.code);
/** A language code as a case-insensitive pattern (`fr` → `[fF][rR]`): `has` values are matched case-sensitively. */
const anyCase = (code: string) => code.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);

/**
 * After a language range, "this entry is refused": a `q` parameter of zero (`;q=0`, `0.`, `0.0`, `0.00`, `0.000`, any
 * case and spacing), which RFC 9110 defines as "not acceptable". Stays inside its entry (`[^,]*`).
 */
const REFUSED = "[^,]*;\\s*[qQ]\\s*=\\s*0(?:\\.0*)?\\s*(?:[;,]|$)";

/**
 * `Accept-Language` value pattern (matched whole by Next) for "the first offered language listed is `code`": skips the
 * entries in other languages (`de-DE,de;q=0.9,fr` → fr) and the entries refused with `q=0` (`fr;q=0, es` is not
 * French), stops at the first offered one that is not refused. q-values are not weighed otherwise. Each skipped entry
 * can only match one way (`[^,]*,`) and the lookaheads stay inside their entry, so a long hostile header costs linear
 * time, not exponential backtracking. The proxy's matcher for gated languages is this pattern too (src/proxy.ts).
 */
export function firstOfferedLanguagePattern(code: string, offered: readonly string[]): string {
  const wanted = (re: string) => `${re}(?![a-zA-Z])(?!${REFUSED})`;
  return `(?:(?!\\s*${wanted(`(?:${offered.map(anyCase).join("|")})`)})[^,]*,)*\\s*${wanted(anyCase(code))}.*`;
}

/** The rewrites of the bare paths, generated from the locale registry. */
export function localeRewrites(registry: readonly LocaleDef[] = LOCALE_REGISTRY, source: string = SOURCE_LOCALE): LocaleRewrite[] {
  const offered = codes(registry.filter((l) => l.enabled === true));
  // Every known language is excluded, offered or not: `/es/…` is never a bare path, even while its flag is off.
  const skipped = [...codes(registry), ...NOT_PAGE_SEGMENTS].join("|");
  // One or more characters, no dot anywhere, first segment not a language nor a generated file. `/` has its own entry:
  // `/:path` would turn it into `/fr/`.
  const page = `/:path((?!(?:${skipped})(?:/|$))[^.]+)`;
  const to = (code: string, extra: Omit<LocaleRewrite, "source" | "destination">) => [
    { source: "/", destination: `/${code}`, ...extra },
    { source: page, destination: `/${code}/:path`, ...extra },
  ];
  const offeredCookie = `(?:${offered.join("|")})`;
  return [
    ...offered.flatMap((code) => to(code, { has: [{ type: "cookie", key: LOCALE_COOKIE, value: code }] })),
    ...offered
      .filter((code) => code !== source)
      .flatMap((code) =>
        to(code, {
          has: [{ type: "header", key: "accept-language", value: firstOfferedLanguagePattern(code, offered) }],
          missing: [
            { type: "cookie", key: LOCALE_COOKIE, value: offeredCookie },
            { type: "cookie", key: SESSION_COOKIE },
          ],
        }),
      ),
    ...to(source, {}),
  ];
}
