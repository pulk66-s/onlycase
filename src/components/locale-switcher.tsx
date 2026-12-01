"use client";

import { LOCALES, LOCALE_LABELS, isLocale } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { HOME_PATHS } from "@/lib/site";

/**
 * Language menu: stores the choice in a cookie (and on the account when signed in), then reloads. Lists every entry of `LOCALES`.
 * On a home page, it goes to the home page of the chosen language instead, since `/fr` is always in French.
 */
export function LocaleSwitcher() {
  const current = useLocale();
  const t = useT();
  async function choose(locale: string) {
    if (!isLocale(locale) || locale === current) return;
    await fetch("/api/locale", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locale }) }).catch(() => {});
    if ((Object.values(HOME_PATHS) as string[]).includes(window.location.pathname)) window.location.assign(HOME_PATHS[locale] + window.location.hash);
    else window.location.reload();
  }
  return (
    <select className="locale-switch" value={current} aria-label={t("Language")} onChange={(e) => void choose(e.target.value)}>
      {LOCALES.map((l) => (
        <option key={l} value={l} lang={l}>{LOCALE_LABELS[l]}</option>
      ))}
    </select>
  );
}
