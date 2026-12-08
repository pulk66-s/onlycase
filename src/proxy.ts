import { NextResponse, type NextRequest } from "next/server";
import { cookieLocale, DEFAULT_LOCALE, HAS_GATED_LOCALES, LOCALES, localizedPath, splitLocalePrefix, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { firstOfferedLanguagePattern } from "@/i18n/rewrites";
import { newNonce, reportOnlyPolicy } from "@/lib/csp";
import { isPublicPath } from "@/lib/public-paths";

/**
 * The languages on offer: no database read unless some language waits on a feature flag. If the flags cannot be read
 * (database down), only the always-on languages: a gated one counts as off, and English and French pages keep working.
 */
async function enabled(): Promise<readonly Locale[]> {
  if (!HAS_GATED_LOCALES) return STATIC_LOCALES;
  try {
    return await (await import("@/server/locales")).enabledLocales();
  } catch {
    return STATIC_LOCALES;
  }
}

const isStatic = (code: string) => (STATIC_LOCALES as readonly string[]).includes(code);

/**
 * The first language of `Accept-Language` that is on offer, entries with `q=0` skipped: the rule the bare-path rewrites
 * follow (src/i18n/rewrites.ts, first offered language listed), so the proxy and the rewrites never disagree.
 */
function firstListedLocale(header: string | null, offered: readonly Locale[]): Locale | null {
  for (const part of (header ?? "").split(",")) {
    const [range, ...params] = part.trim().split(";");
    const base = range.trim().split("-")[0].toLowerCase();
    if (!(offered as readonly string[]).includes(base)) continue;
    // A zero q-value, as the rewrites' pattern reads it (`REFUSED`: `0`, `0.`, `0.0`…).
    if (params.some((x) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/i.test(x))) continue;
    return base as Locale;
  }
  return null;
}

/**
 * A plain 404 for an address that must not exist (yet). Never a rewrite to the not-found page: a proxy rewrite is
 * served in-process only when its URL has the server's own origin, which Next's `127.0.0.1` → `localhost` normalisation
 * breaks on production's standalone server (see src/i18n/rewrites.ts).
 */
const notFound = () => new NextResponse("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });

/** A redirect to a path of this site, built from the request's own URL (Next sends it as a relative Location). */
const redirectTo = (req: NextRequest, pathname: string, status: 307 | 308) => {
  const url = req.nextUrl.clone();
  url.pathname = pathname;
  const res = NextResponse.redirect(url, status);
  // Depends on the visitor's cookie or browser (bare paths): never stored by a shared cache.
  if (status === 307) res.headers.set("Cache-Control", "private, no-store");
  return res;
};

/** The session cookie (`SESSION_COOKIE` of src/server/auth.ts). */
const SESSION_COOKIE = "oc_session";

/**
 * A bare path (`/`, `/aide`) for a visitor whose language waits on a flag (Spanish behind `lang_es`): next.config.ts has
 * no rewrite for such a language (flags are unknown at build time), so its public pages are reached by a redirect to
 * their prefix (`/aide` → `/es/aide`), never a rewrite. The language is the `oc_locale` cookie, else, for a visitor who
 * is not signed in and has no cookie for an always-on language, the best language of `Accept-Language`. Null (the
 * request goes on to the rewrites) for an app page, a language that is always on (the rewrites serve it) or one whose
 * flag is off.
 *
 * Gap: an app page other than the home page (`/demo`) has no prefixed address, so a Spanish visitor gets it in the
 * language the rewrites pick (browser, else English). The member app itself lives on the home page, so `/es` serves it
 * in Spanish.
 */
async function gatedLanguageRedirect(req: NextRequest, path: string) {
  if (!isPublicPath(path)) return null;
  const cookie = cookieLocale(req.headers.get("cookie"));
  const gatedCookie = cookie !== null && !isStatic(cookie);
  if (cookie !== null && !gatedCookie) return null;
  const offered = await enabled();
  let lang: Locale | null = null;
  if (gatedCookie && (offered as readonly string[]).includes(cookie)) lang = cookie as Locale;
  else if (!req.cookies.has(SESSION_COOKIE)) lang = firstListedLocale(req.headers.get("accept-language"), offered);
  if (!lang || STATIC_LOCALES.includes(lang)) return null;
  return redirectTo(req, localizedPath(lang, path), 307);
}

/**
 * Language prefixes, plus the bare paths of visitors who may want a language behind a flag (`mayWantGatedLanguage`).
 * Other bare paths are never handled here: next.config.ts rewrites them to the visitor's language
 * (src/i18n/rewrites.ts). This only answers (null: the request goes on), never rewrites:
 * - `/en/…` → redirect to the bare path, which is the English address (x-default);
 * - a prefix whose language is not on offer yet (flag off) → 404;
 * - a prefix on an app page (`/fr/demo`) → redirect to the bare path: the app behind sign-in has a single address;
 * - a prefixed public page (`/fr/aide`) and the preview images (`/fr/opengraph-image/card`) → served as they are, by
 *   `app/[lang]`;
 * - a bare public page for a gated language that is on → redirect to its prefix (`gatedLanguageRedirect`).
 * A first segment that is not a known language (`/de/aide`) goes on to the rewrites, then to the not-found page.
 */
async function languageAnswer(req: NextRequest): Promise<NextResponse | null> {
  const { pathname } = req.nextUrl;
  const { locale, path } = splitLocalePrefix(pathname);
  const first = pathname.split("/")[1];
  // `/index` is how Next names the root's RSC payload (`/index.rsc`): the home page.
  if (!locale && first !== DEFAULT_LOCALE) {
    if (!HAS_GATED_LOCALES || !mayWantGatedLanguage(req)) return null;
    return gatedLanguageRedirect(req, pathname === "/index" ? "/" : pathname);
  }
  // An always-on language (`/en/…`, `/fr/…`) never depends on a flag: no database read.
  const offered = first === DEFAULT_LOCALE || (locale && isStatic(locale)) ? STATIC_LOCALES : await enabled();
  // Link preview images of each language (app/[lang]/opengraph-image.tsx), English included: served as they are, except
  // for a language that is not on offer.
  if (pathname.includes("/opengraph-image")) return locale && !offered.includes(locale) ? notFound() : null;
  if (first === DEFAULT_LOCALE) return redirectTo(req, pathname.slice(first.length + 1) || "/", 308);
  if (!offered.includes(locale!)) return notFound();
  if (!isPublicPath(path)) return redirectTo(req, path, 307);
  return null;
}

/**
 * The DSA pages (`/dsa`, `/dsa/complaint`) exist only while the `dsa` flag is on. Their layout calls `notFound()` too, but
 * behind the prerendered shell that answer would be a 200: the proxy (which runs on every page request, see `config`)
 * answers a real 404 first. The flag is only read for these paths; a database that cannot be read counts as off.
 */
const isDsaPath = (path: string) => path === "/dsa" || path.startsWith("/dsa/");
async function dsaOn() {
  try {
    return await (await import("@/server/flags")).isEnabled("dsa");
  } catch {
    return false;
  }
}

/** The languages that wait on a flag, each with the `Accept-Language` pattern of the bare-path rewrites. */
const GATED = LOCALES.filter((l) => !isStatic(l)).map((code) => ({ code, browser: new RegExp(`^(?:${firstOfferedLanguagePattern(code, LOCALES)})$`) }));
const STATIC_COOKIE = new RegExp(`^(?:${STATIC_LOCALES.join("|")})$`);

/**
 * The conditions of the bare-path entries of `config.matcher` (a cookie of a gated language; or a browser whose first
 * offered language is gated, with neither a cookie of an always-on language nor a session), checked here too: the proxy
 * also runs on every page now, for the CSP nonce. A bare path that matches none of them is let through without
 * reading the flags, as before.
 */
function mayWantGatedLanguage(req: NextRequest) {
  const cookie = req.cookies.get("oc_locale")?.value;
  if (cookie !== undefined && GATED.some((g) => g.code === cookie)) return true;
  if ((cookie !== undefined && STATIC_COOKIE.test(cookie)) || req.cookies.has(SESSION_COOKIE)) return false;
  const header = req.headers.get("accept-language");
  return header !== null && GATED.some((g) => g.browser.test(header));
}

/**
 * The request goes on with the strict report-only policy (src/lib/csp.ts): its nonce goes in the request's own
 * `Content-Security-Policy-Report-Only` header, where Next reads it while rendering a page (and adds it to its scripts),
 * and the same policy goes on the response. A CSP header sent by the client is dropped: Next would read its nonce.
 */
function withReportOnlyCsp(req: NextRequest) {
  const policy = reportOnlyPolicy(newNonce());
  const headers = new Headers(req.headers);
  headers.delete("content-security-policy");
  headers.set("content-security-policy-report-only", policy);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy-Report-Only", policy);
  return res;
}

/**
 * The language rules (`languageAnswer`: a redirect or a 404), else the request goes on: with the report-only CSP for a
 * page, as is for what is no HTML page but reaches the proxy through its language matchers (a preview image, an RSC
 * request of a client-side navigation). Next strips the `RSC` header and the `_rsc` parameter before the proxy runs
 * (only the matcher sees them), so a fetch is told by `Sec-Fetch-Dest: empty`, which browsers send on every fetch and
 * never on a page load.
 */
export async function proxy(req: NextRequest) {
  if (isDsaPath(req.nextUrl.pathname) && !(await dsaOn())) return notFound();
  const answer = await languageAnswer(req);
  if (answer) return answer;
  if (req.headers.get("sec-fetch-dest") === "empty" || req.nextUrl.pathname.includes("/opengraph-image")) return NextResponse.next();
  return withReportOnlyCsp(req);
}

export const config = {
  // Literal, as Next reads it at build time.
  matcher: [
    // Two-letter first segments (`/fr`, `/en/aide`, `/de/x`): the proxy checks the segment against the locale registry.
    "/([a-z]{2})",
    "/([a-z]{2})/:path*",
    // Bare public pages, only for a visitor who may want a language behind a flag (Spanish, `lang_es`): its cookie, or a
    // browser that lists it while no cookie of an always-on language is set. Everyone else never runs the proxy there.
    // The source is the bare public pages (`/`, `/aide…`, `/creators…`, `/legal…`: `PUBLIC_PATH_PREFIXES`; `/index` for
    // the root's RSC payload). One entry per gated language of the registry (a test checks it); `has` values are matched
    // whole. The browser condition is the bare-path rewrites' rule (`firstOfferedLanguagePattern("es", [en, fr, es])` of
    // src/i18n/rewrites.ts, a test checks it is that very string): Spanish is the first offered language listed that is
    // not refused with `q=0`. Linear: each skipped entry can only match one way.
    { source: "/((?:index|aide|creators|legal)(?:/.*)?)?", has: [{ type: "cookie", key: "oc_locale", value: "es" }] },
    {
      source: "/((?:index|aide|creators|legal)(?:/.*)?)?",
      has: [{ type: "header", key: "accept-language", value: "(?:(?!\\s*(?:[eE][nN]|[fF][rR]|[eE][sS])(?![a-zA-Z])(?![^,]*;\\s*[qQ]\\s*=\\s*0(?:\\.0*)?\\s*(?:[;,]|$)))[^,]*,)*\\s*[eE][sS](?![a-zA-Z])(?![^,]*;\\s*[qQ]\\s*=\\s*0(?:\\.0*)?\\s*(?:[;,]|$)).*" }],
      missing: [{ type: "cookie", key: "oc_locale", value: "(?:en|fr)" }, { type: "cookie", key: "oc_session" }],
    },
    // Every page, for the nonce of the report-only CSP (`withReportOnlyCsp`): not the API, Next's files, the files with
    // an extension (sitemap.xml, robots.txt, manifest.webmanifest…), the generated icons, nor the RSC requests of
    // client-side navigations and prefetches (no HTML: their scripts come from the page already loaded). A document
    // request that only carries Next-Router-Prefetch still runs it (header set, client-sent CSP request header dropped).
    {
      source: "/((?!api(?:/|$)|_next/|icon$|apple-icon$|[^/]*\\.[^/]*$).*)",
      missing: [{ type: "header", key: "rsc" }],
    },
  ],
};
