import type { Metadata } from "next";
import { Home } from "@/components/home";
import { getLocale } from "@/i18n/server";
import { homePath, homeSeo, localeAlternates, ogImage, ogLocales, OPEN_GRAPH, TWITTER } from "@/lib/site";
import { offeredLocales } from "@/server/locales";

/** Home page of a language (`/`, `/fr`…): the entry point of the app, and what search engines index of each language. */
export async function generateMetadata(): Promise<Metadata> {
  const [locale, enabled] = await Promise.all([getLocale(), offeredLocales()]);
  const { title, description } = homeSeo(locale);
  return {
    title: { absolute: title },
    description,
    alternates: localeAlternates(locale, "/", enabled),
    openGraph: { type: OPEN_GRAPH.type, siteName: OPEN_GRAPH.siteName, title, description, url: homePath(locale), ...ogLocales(locale, enabled) },
    twitter: { card: TWITTER.card, title, description, images: ogImage(locale) },
  };
}

export default function Page() {
  return <Home />;
}
