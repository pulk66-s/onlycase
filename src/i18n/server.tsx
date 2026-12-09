import { lang } from "next/root-params";
import type { ReactNode } from "react";
import { asLocale, type Locale } from "./config";
import { I18nProvider } from "./provider";
import { translator } from "./translate";

export { localeOfRequest } from "./request";

/**
 * Locale of the page being rendered (Server Components): the `[lang]` segment of the root layout: the URL
 * prefix (`/fr/aide`) or, on a bare path, the visitor's cookie or browser, put there by the next.config.ts rewrites
 * (src/i18n/rewrites.ts).
 */
export async function getLocale(): Promise<Locale> {
  return asLocale(await lang());
}

/** Translator for Server Components. */
export async function getT() {
  return translator(await getLocale());
}

/** Makes the page's locale available to every Client Component below. */
export async function LocaleScope({ children }: { children: ReactNode }) {
  return <I18nProvider locale={await getLocale()}>{children}</I18nProvider>;
}
