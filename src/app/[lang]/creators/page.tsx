import type { Metadata } from "next";
import { Suspense } from "react";
import { CreatorDirectory } from "@/components/public-creator";
import { getLocale, getT } from "@/i18n/server";
import { localeAlternates, ogImage, ogLocales, OPEN_GRAPH, TWITTER } from "@/lib/site";
import { enabledLocales } from "@/server/locales";
import { listPublicCreators } from "@/server/public-creators";

export async function generateMetadata(): Promise<Metadata> {
  const [t, locale, enabled] = await Promise.all([getT(), getLocale(), enabledLocales()]);
  const alternates = localeAlternates(locale, "/creators", enabled);
  const title = t("OnlyCase creators");
  const description = t("Discover the creators publishing photo collections on OnlyCase: their series, rarities and case prices.");
  return {
    title: { absolute: title },
    description,
    alternates,
    openGraph: { ...OPEN_GRAPH, title, description, url: alternates.canonical, ...ogLocales(locale, enabled) },
    twitter: { ...TWITTER, title, description, images: ogImage(locale) },
  };
}

export default function CreatorsPage() {
  return (
    <Suspense fallback={<p className="note">…</p>}>
      <Directory />
    </Suspense>
  );
}

async function Directory() {
  const [creators, locale] = await Promise.all([listPublicCreators(), getLocale()]);
  return <CreatorDirectory creators={creators} locale={locale} />;
}
