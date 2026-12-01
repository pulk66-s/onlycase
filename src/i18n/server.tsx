import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, type Locale } from "./config";
import { I18nProvider } from "./provider";
import { translator } from "./translate";

/** Locale of the current request (Server Components); English unless the visitor chose another language. */
export async function getLocale(): Promise<Locale> {
  const v = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(v) ? v : DEFAULT_LOCALE;
}

/** Translator for Server Components. */
export async function getT() {
  return translator(await getLocale());
}

/** Locale of an API request, from its cookie header. */
export function localeOfRequest(req: Request): Locale {
  const m = /(?:^|;\s*)oc_locale=(\w+)/.exec(req.headers.get("cookie") ?? "");
  return isLocale(m?.[1]) ? m[1] : DEFAULT_LOCALE;
}

/** Makes the visitor's locale available to every Client Component below. */
export async function LocaleScope({ children }: { children: ReactNode }) {
  return <I18nProvider locale={await getLocale()}>{children}</I18nProvider>;
}
