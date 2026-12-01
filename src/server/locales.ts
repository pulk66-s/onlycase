import { HAS_GATED_LOCALES, localesEnabledBy, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { localeOfRequest } from "@/i18n/request";
import { getFlags } from "./flags";

/**
 * The languages offered right now: those of the registry that are always on, plus each gated one whose flag is on.
 * Reads the flags (cached a few seconds) only when some language is gated, so today it costs nothing.
 */
export async function enabledLocales(): Promise<readonly Locale[]> {
  return HAS_GATED_LOCALES ? localesEnabledBy(await getFlags()) : STATIC_LOCALES;
}

/** `localeOfRequest` with the languages offered right now. */
export async function requestLocale(req: Request): Promise<Locale> {
  return localeOfRequest(req, await enabledLocales());
}
