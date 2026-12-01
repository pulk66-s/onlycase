import { cacheLife } from "next/cache";
import { HAS_GATED_LOCALES, localesEnabledBy, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { localeOfRequest } from "@/i18n/request";
import { FLAGS, type FlagKey } from "@/lib/flags";
import { prisma } from "./db";
import { getFlags } from "./flags";

/**
 * The languages offered right now: those of the registry that are always on, plus each gated one whose flag is on.
 * Reads the flags (cached a few seconds) only when some language is gated. For requests: the proxy, the API, the
 * sitemap. Not for what is prerendered (metadata, layouts): the flag cache reads the clock, which prerendering refuses;
 * those use `offeredLocales()`.
 */
export async function enabledLocales(): Promise<readonly Locale[]> {
  return HAS_GATED_LOCALES ? localesEnabledBy(await getFlags()) : STATIC_LOCALES;
}

/**
 * `enabledLocales()` for the prerendered public pages: the language menu and the hreflang alternates of their metadata.
 * A cached function (`"use cache"`), so the pages stay static: computed at build time, then regenerated in the
 * background at most a minute after a request finds it stale, so switching a language flag reaches these pages within a
 * minute or so (its URL prefix, which the proxy checks on every request with `enabledLocales()`, follows at once). A
 * database that cannot be reached (a build without one) leaves the gated languages off, which is their safe default.
 */
export async function offeredLocales(): Promise<Locale[]> {
  "use cache";
  // revalidate ≥ a few seconds and expire ≥ 5 minutes keep it in the prerendered pages (a shorter life would make every
  // public page dynamic).
  cacheLife({ stale: 300, revalidate: 60, expire: 3600 });
  if (!HAS_GATED_LOCALES) return [...STATIC_LOCALES];
  try {
    const rows = await prisma.featureFlag.findMany({ select: { key: true, enabled: true } });
    const state: Partial<Record<string, boolean>> = Object.fromEntries(Object.entries(FLAGS).map(([k, f]) => [k, f.default]));
    for (const r of rows) if (r.key in FLAGS) state[r.key as FlagKey] = r.enabled;
    return localesEnabledBy(state);
  } catch {
    return [...STATIC_LOCALES];
  }
}

/** `localeOfRequest` with the languages offered right now. */
export async function requestLocale(req: Request): Promise<Locale> {
  return localeOfRequest(req, await enabledLocales());
}
