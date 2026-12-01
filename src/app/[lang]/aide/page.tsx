import type { Metadata } from "next";
import { HelpView } from "@/components/help";
import { getLocale, getT } from "@/i18n/server";
import { localeAlternates, ogImage, ogLocales, OPEN_GRAPH, TWITTER } from "@/lib/site";
import { enabledLocales } from "@/server/locales";

export async function generateMetadata(): Promise<Metadata> {
  const [t, locale, enabled] = await Promise.all([getT(), getLocale(), enabledLocales()]);
  const alternates = localeAlternates(locale, "/aide", enabled);
  const title = t("OnlyCase help guide");
  const description = t("How every OnlyCase feature works, step by step: opening cases, collection, shards, trades, subscriptions, streaks, fairness and the creator studio.");
  return {
    title: { absolute: title },
    description,
    alternates,
    openGraph: { ...OPEN_GRAPH, title, description, url: alternates.canonical, ...ogLocales(locale, enabled) },
    twitter: { ...TWITTER, title, description, images: ogImage(locale) },
  };
}

export default function HelpPage() {
  return <main><HelpView /></main>;
}
