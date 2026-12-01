"use client";

import { HAS_GATED_LOCALES, LOCALE_LABELS, STATIC_LOCALES, isLocale, localesEnabledBy, localizedPath, splitLocalePrefix, type Locale } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { isPublicPath } from "@/lib/public-paths";
import { useFlags } from "./flags";

/**
 * Language menu: stores the choice in a cookie (and on the account when signed in), then reloads. Lists the languages on
 * offer: `enabled` when the server passes them, else the always-on ones plus each gated one whose flag is on (the
 * flags are only polled while some language is gated). On a public page it goes to the same page in the chosen
 * language (`/fr/aide` ↔ `/aide`), since a prefixed address is always in its language.
 */
export function LocaleSwitcher({ enabled }: { enabled?: readonly Locale[] }) {
  if (enabled || !HAS_GATED_LOCALES) return <Menu enabled={enabled ?? STATIC_LOCALES} />;
  return <FlaggedMenu />;
}

function FlaggedMenu() {
  return <Menu enabled={localesEnabledBy(useFlags())} />;
}

function Menu({ enabled }: { enabled: readonly Locale[] }) {
  const current = useLocale();
  const t = useT();
  async function choose(locale: string) {
    if (!isLocale(locale) || locale === current) return;
    await fetch("/api/locale", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locale }) }).catch(() => {});
    const { path } = splitLocalePrefix(window.location.pathname);
    const target = isPublicPath(path) ? localizedPath(locale, path) : window.location.pathname;
    // Same address (a bare path, whose language is the cookie): only a reload renders it again.
    if (target === window.location.pathname) window.location.reload();
    else window.location.assign(target + window.location.search + window.location.hash);
  }
  return (
    <select className="locale-switch" value={current} aria-label={t("Language")} onChange={(e) => void choose(e.target.value)}>
      {enabled.map((l) => (
        <option key={l} value={l} lang={l}>{LOCALE_LABELS[l]}</option>
      ))}
    </select>
  );
}
