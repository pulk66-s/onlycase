import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { COMPANY, LEGAL_PAGES } from "@/lib/legal/company";
import { getLocale, getT } from "@/i18n/server";
import { CONTENT } from "../content";
import { CONTENT_FR_A } from "../content.fr-a";
import { CONTENT_FR_B } from "../content.fr-b";

export function generateStaticParams() {
  return LEGAL_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps<"/legal/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const t = await getT();
  const page = LEGAL_PAGES.find((p) => p.slug === slug);
  return { title: page ? `${t(page.title)} · OnlyCase` : "OnlyCase" };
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
  // French texts fall back to the English ones page by page while they are being written.
  const content = (await getLocale()) === "fr" ? { ...CONTENT, ...CONTENT_FR_A, ...CONTENT_FR_B } : CONTENT;
  return (
    <article className="legal-doc">
      <h1>{t(page.title)}</h1>
      <p className="updated">{t("Last updated: {date}", { date: t(COMPANY.updatedAt) })}</p>
      {content[page.slug]}
    </article>
  );
}
