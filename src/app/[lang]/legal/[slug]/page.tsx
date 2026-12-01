import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { COMPANY, LEGAL_PAGES, legalTextLocale, type LegalSlug } from "@/lib/legal/company";
import type { Locale } from "@/i18n/config";
import { getLocale, getT } from "@/i18n/server";
import { localeAlternates, ogImage, ogLocales, OPEN_GRAPH, TWITTER } from "@/lib/site";
import { enabledLocales } from "@/server/locales";
import { CONTENT } from "../content";
import { CONTENT_FR_A } from "../content.fr-a";
import { CONTENT_FR_B } from "../content.fr-b";

/**
 * Legal texts per language of the texts (`legalTextLocale`): a language without validated texts shows the French ones,
 * which prevail. A page missing from a language falls back to the English one.
 */
const TEXTS: Partial<Record<Locale, Partial<Record<LegalSlug, ReactNode>>>> = { en: CONTENT, fr: { ...CONTENT_FR_A, ...CONTENT_FR_B } };

export function generateStaticParams() {
  return LEGAL_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps<"/[lang]/legal/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const [t, locale, enabled] = await Promise.all([getT(), getLocale(), enabledLocales()]);
  const page = LEGAL_PAGES.find((p) => p.slug === slug);
  if (!page) return { robots: { index: false } };
  const title = t(page.title);
  const description = t("{page} of OnlyCase, the platform where you open photo cases published by creators.", { page: title });
  const alternates = localeAlternates(locale, `/legal/${page.slug}`, enabled);
  return {
    title,
    description,
    alternates,
    openGraph: { ...OPEN_GRAPH, title, description, url: alternates.canonical, ...ogLocales(locale, enabled) },
    twitter: { ...TWITTER, title, description, images: ogImage(locale) },
  };
}

export default function LegalPage({ params }: PageProps<"/[lang]/legal/[slug]">) {
  return (
    <Suspense fallback={<p className="updated">…</p>}>
      <LegalDoc params={params} />
    </Suspense>
  );
}

async function LegalDoc({ params }: { params: PageProps<"/[lang]/legal/[slug]">["params"] }) {
  const { slug } = await params;
  const page = LEGAL_PAGES.find((p) => p.slug === slug);
  if (!page) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const textLocale = legalTextLocale(locale);
  const content = { ...CONTENT, ...TEXTS[textLocale] };
  return (
    <article className="legal-doc">
      <h1>{t(page.title)}</h1>
      <p className="updated">{t("Last updated: {date}", { date: t(COMPANY.updatedAt) })}</p>
      {textLocale !== locale && (
        <p className="draft legal-fallback" role="note">
          {t("This page is shown in French, the version that prevails. A translation validated by a lawyer is on its way.")}
        </p>
      )}
      {textLocale !== locale ? <div lang={textLocale}>{content[page.slug]}</div> : content[page.slug]}
    </article>
  );
}
