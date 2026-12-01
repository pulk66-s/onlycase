import { NextResponse, type NextRequest } from "next/server";
import { DEFAULT_LOCALE, HAS_GATED_LOCALES, splitLocalePrefix, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { isPublicPath } from "@/lib/public-paths";

/** The languages on offer: no database read unless some language waits on a feature flag. */
async function enabled(): Promise<readonly Locale[]> {
  if (!HAS_GATED_LOCALES) return STATIC_LOCALES;
  return (await import("@/server/locales")).enabledLocales();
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
  return NextResponse.redirect(url, status);
};

/**
 * Language prefixes only (see `config.matcher`): bare paths never come here, next.config.ts rewrites them to the
 * visitor's language (src/i18n/rewrites.ts). This only answers, never rewrites:
 * - `/en/…` → redirect to the bare path, which is the English address (x-default);
 * - a prefix whose language is not on offer yet (flag off) → 404;
 * - a prefix on an app page (`/fr/demo`) → redirect to the bare path: the app behind sign-in has a single address;
 * - a prefixed public page (`/fr/aide`) and the preview images (`/fr/opengraph-image/card`) → served as they are, by
 *   `app/[lang]`.
 * A first segment that is not a known language (`/de/aide`) goes on to the rewrites, then to the not-found page.
 */
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const { locale, path } = splitLocalePrefix(pathname);
  const first = pathname.split("/")[1];
  if (!locale && first !== DEFAULT_LOCALE) return NextResponse.next();
  const offered = await enabled();
  // Link preview images of each language (app/[lang]/opengraph-image.tsx), English included: served as they are, except
  // for a language that is not on offer.
  if (pathname.includes("/opengraph-image")) return locale && !offered.includes(locale) ? notFound() : NextResponse.next();
  if (first === DEFAULT_LOCALE) return redirectTo(req, pathname.slice(first.length + 1) || "/", 308);
  if (!offered.includes(locale!)) return notFound();
  if (!isPublicPath(path)) return redirectTo(req, path, 307);
  return NextResponse.next();
}

export const config = {
  // Two-letter first segments only (`/fr`, `/en/aide`, `/de/x`): the only addresses the proxy has a say on. Literal, as
  // Next reads it at build time; the proxy itself checks the segment against the locale registry.
  matcher: ["/([a-z]{2})", "/([a-z]{2})/:path*"],
};
