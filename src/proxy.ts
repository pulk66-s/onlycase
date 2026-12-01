import { NextResponse, type NextRequest } from "next/server";
import { DEFAULT_LOCALE, HAS_GATED_LOCALES, splitLocalePrefix, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { localeOfHeaders } from "@/i18n/request";
import { isPublicPath } from "@/lib/public-paths";

/** The languages on offer: no database read unless some language waits on a feature flag. */
async function enabled(): Promise<readonly Locale[]> {
  if (!HAS_GATED_LOCALES) return STATIC_LOCALES;
  return (await import("@/server/locales")).enabledLocales();
}

/** The not-found page, with its 404 status, for an address that must not exist (yet). */
const notFound = (req: NextRequest) => NextResponse.rewrite(new URL(`/${DEFAULT_LOCALE}/404`, req.url));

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
  const { pathname, search } = req.nextUrl;
  const offered = await enabled();
  // Link preview images of each language (app/[lang]/opengraph-image.tsx): served as they are, except for a language
  // that is not on offer.
  if (pathname.includes("/opengraph-image")) {
    const { locale } = splitLocalePrefix(pathname);
    return locale && !offered.includes(locale) ? notFound(req) : NextResponse.next();
  }
  const first = pathname.split("/")[1];
  if (first === DEFAULT_LOCALE) return NextResponse.redirect(new URL((pathname.slice(first.length + 1) || "/") + search, req.url), 308);
  const { locale, path } = splitLocalePrefix(pathname);
  if (locale) {
    if (!offered.includes(locale)) return notFound(req);
    if (!isPublicPath(path)) return NextResponse.redirect(new URL(path + search, req.url), 307);
    const target = `/${locale}${path === "/" ? "" : path}`;
    return target === pathname ? NextResponse.next() : NextResponse.rewrite(new URL(target + search, req.url));
  }
  const lang = localeOfHeaders(req.headers.get("cookie"), req.headers.get("accept-language"), offered);
  const res = NextResponse.rewrite(new URL(`/${lang}${pathname === "/" ? "" : pathname}${search}`, req.url));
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
