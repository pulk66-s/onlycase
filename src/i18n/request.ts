import { cookieLocale, resolveLocale, STATIC_LOCALES, type Locale } from "./config";

/** The session cookie (`SESSION_COOKIE` of src/server/auth.ts), spotted here without importing the server code. */
const SESSION_COOKIE_RE = /(?:^|;\s*)oc_session=/;

/**
 * Language of a request from its headers: the `oc_locale` cookie, else, for a visitor who is not signed in,
 * `Accept-Language`, else English. A signed-in member without the cookie stays on English, as before detection existed:
 * their language is `User.locale`, which signing in copies into the cookie.
 */
export function localeOfHeaders(cookieHeader: string | null | undefined, acceptLanguage: string | null | undefined, enabled: readonly Locale[] = STATIC_LOCALES): Locale {
  const member = SESSION_COOKIE_RE.test(cookieHeader ?? "");
  return resolveLocale(cookieLocale(cookieHeader), member ? null : acceptLanguage, enabled);
}

/** Locale of an API request (see `localeOfHeaders`); `enabled` from `enabledLocales()` when a language is behind a flag. */
export function localeOfRequest(req: Request, enabled: readonly Locale[] = STATIC_LOCALES): Locale {
  return localeOfHeaders(req.headers.get("cookie"), req.headers.get("accept-language"), enabled);
}
