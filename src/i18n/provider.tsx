"use client";

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import type { Locale } from "./config";
import { DEFAULT_LOCALE } from "./config";
import { translator, type TFunction } from "./translate";
import { setUiLocale } from "@/components/types";

const LocaleContext = createContext<Locale>(DEFAULT_LOCALE);

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  // Plain formatting helpers (money, percentages) read the locale from a module variable: set it before children render.
  setUiLocale(locale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext);

/** `const t = useT(); t("Open a case")` — see translate.ts. */
export function useT(): TFunction {
  const locale = useLocale();
  return useMemo(() => translator(locale), [locale]);
}
