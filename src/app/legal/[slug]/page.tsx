import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { COMPANY, LEGAL_PAGES, type LegalSlug } from "@/lib/legal/company";
import type { Locale } from "@/i18n/config";
import { getLocale, getT } from "@/i18n/server";
import { OPEN_GRAPH, TWITTER } from "@/lib/site";
import { CONTENT } from "../content";
import { CONTENT_FR_A } from "../content.fr-a";
import { CONTENT_FR_B } from "../content.fr-b";

/** Translated legal texts per language; a page missing from a language falls back to the English one. */
const TRANSLATED: Partial<Record<Locale, Partial<Record<LegalSlug, ReactNode>>>> = { fr: { ...CONTENT_FR_A, ...CONTENT_FR_B } };

export function generateStaticParams() {
  return LEGAL_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps<"/legal/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const t = await getT();
  const page = LEGAL_PAGES.find((p) => p.slug === slug);
  if (!page) return { robots: { index: false } };
  const title = t(page.title);
  const description = t("{page} of OnlyCase, the platform where you open photo cases published by creators.", { page: title });
  return {
    title,
    description,
    alternates: { canonical: `/legal/${page.slug}` },
    openGraph: { ...OPEN_GRAPH, title, description, url: `/legal/${page.slug}` },
    twitter: { ...TWITTER, title, description },
  };
}

export default function LegalPage({ params }: PageProps<"/legal/[slug]">) {
  return (
    <Suspense fallback={<p className="updated">…</p>}>
      <LegalDoc params={params} />
    </Suspense>
  );
}

async function LegalDoc({ params }: { params: PageProps<"/legal/[slug]">["params"] }) {
  const { slug } = await params;
  const page = LEGAL_PAGES.find((p) => p.slug === slug);
  if (!page) notFound();
  const t = await getT();
  const content = { ...CONTENT, ...TRANSLATED[await getLocale()] };
  return (
    <article className="legal-doc">
      <h1>{t(page.title)}</h1>
      <p className="updated">{t("Last updated: {date}", { date: t(COMPANY.updatedAt) })}</p>
      {content[page.slug]}
    </article>
  );
}
