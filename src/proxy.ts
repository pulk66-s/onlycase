import { NextResponse, type NextRequest } from "next/server";
import { DEFAULT_LOCALE, HAS_GATED_LOCALES, splitLocalePrefix, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { localeOfHeaders } from "@/i18n/request";
import { isPublicPath } from "@/lib/public-paths";

/** The languages on offer: no database read unless some language waits on a feature flag. */
async function enabled(): Promise<readonly Locale[]> {
  if (!HAS_GATED_LOCALES) return STATIC_LOCALES;
  return (await import("@/server/locales")).enabledLocales();
}

/**
 * The same request at another path, built from `req.nextUrl` (never `new URL(…, req.url)`). In the standalone server
 * (`node server.js` behind nginx, HOSTNAME=127.0.0.1), `req.url`'s origin is not the one the server listens on, so a
 * rewrite built from it counts as EXTERNAL: Next fetches it over HTTP, the proxy runs again on `/en`, redirects to `/`, and
 * `/` loops forever (308 → / → 308…). `nextUrl.clone()` keeps the request's own origin, so rewrites stay internal and
 * redirects point back at the address the client used.
 */
function at(req: NextRequest, pathname: string, search = req.nextUrl.search): URL {
  const url = req.nextUrl.clone();
  url.pathname = pathname;
  url.search = search;
  return url;
}

/**
 * Marks a request this proxy has already rewritten. The standalone server (`node server.js`, what production runs) sends a
 * rewritten request through the proxy AGAIN with its new path (`/` → `/en`), unlike `next start`: without this mark the
 * proxy sees `/en`, redirects it to `/`, which is rewritten to `/en` again — an endless 308 loop on every English page.
 * A client sending the header itself only gets the page it asked for, so it bypasses nothing.
 */
const REWRITTEN = "x-oc-locale-rewritten";

/** Rewrites to `url`, marking the request so its second pass through the proxy (standalone server) goes straight on. */
function rewrite(req: NextRequest, url: URL): NextResponse {
  const headers = new Headers(req.headers);
  headers.set(REWRITTEN, "1");
  return NextResponse.rewrite(url, { request: { headers } });
}

/** The not-found page, with its 404 status, for an address that must not exist (yet). */
const notFound = (req: NextRequest) => rewrite(req, at(req, `/${DEFAULT_LOCALE}/404`, ""));

/**
 * Puts every page under its language (`app/[lang]`), so the root layout writes `<html lang>` and each language's pages
 * are prerendered once:
 * - `/fr/aide`: a language prefix on a public page → French, whatever the cookie (what search engines index);
 * - a prefix on an app page (`/fr/demo`) → redirect to the bare path: the app behind sign-in has a single address;
 * - a prefix whose language is not on offer yet (flag off) → 404;
 * - `/en/…` → redirect to the bare path, which is the English address (x-default);
 * - any other bare path → rewritten (never redirected) to the visitor's language: the `oc_locale` cookie, else, for a
 *   visitor who is not signed in, `Accept-Language`, else English.
 */
export async function proxy(req: NextRequest) {
  // Second pass of a request this proxy already rewrote (standalone server): serve it as it is.
  if (req.headers.get(REWRITTEN)) return NextResponse.next();
  const { pathname } = req.nextUrl;
  const offered = await enabled();
  // Link preview images of each language (app/[lang]/opengraph-image.tsx): served as they are, except for a language
  // that is not on offer.
  if (pathname.includes("/opengraph-image")) {
    const { locale } = splitLocalePrefix(pathname);
    return locale && !offered.includes(locale) ? notFound(req) : NextResponse.next();
  }
  const first = pathname.split("/")[1];
  if (first === DEFAULT_LOCALE) return NextResponse.redirect(at(req, pathname.slice(first.length + 1) || "/"), 308);
  const { locale, path } = splitLocalePrefix(pathname);
  if (locale) {
    if (!offered.includes(locale)) return notFound(req);
    if (!isPublicPath(path)) return NextResponse.redirect(at(req, path), 307);
    const target = `/${locale}${path === "/" ? "" : path}`;
    return target === pathname ? NextResponse.next() : rewrite(req, at(req, target));
  }
  const lang = localeOfHeaders(req.headers.get("cookie"), req.headers.get("accept-language"), offered);
  const res = rewrite(req, at(req, `/${lang}${pathname === "/" ? "" : pathname}`));
  // The same address answers in several languages. Next 16.4 overwrites `Vary` on app pages (app-page-runtime
  // `res.setHeader('Vary', …)`), so this does not reach the browser; what keeps shared caches from mixing languages is
  // that every page is sent `Cache-Control: private, no-cache, no-store`. A cache put in front (nginx) must keep that, or
  // add `Vary: Cookie, Accept-Language` itself.
  res.headers.append("Vary", "Cookie, Accept-Language");
  return res;
}

export const config = {
  // Pages only: not the API, Next's assets, files with an extension (favicon.ico, sitemap.xml, robots.txt…) or the
  // generated icons (whole segments only: a page such as /iconic still goes through).
  matcher: ["/((?!api/|_next/|.*\\.|(?:icon|apple-icon|manifest|sitemap|robots|opengraph-image)(?:/|$)).*)"],
};
