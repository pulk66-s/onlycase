"use client";

import { LOCALES, LOCALE_LABELS, type Locale } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";

/** Language switch: stores the choice in a cookie (and on the account when signed in), then reloads. */
export function LocaleSwitcher() {
  const current = useLocale();
  const t = useT();
  async function choose(locale: Locale) {
    if (locale === current) return;
    await fetch("/api/locale", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locale }) }).catch(() => {});
    window.location.reload();
  }
  return (
    <div className="locale-switch" role="group" aria-label={t("Language")}>
      {LOCALES.map((l) => (
        <button key={l} type="button" className={`fchip${l === current ? " on" : ""}`} aria-pressed={l === current} lang={l} onClick={() => void choose(l)}>{LOCALE_LABELS[l]}</button>
      ))}
    </div>
  );
}
