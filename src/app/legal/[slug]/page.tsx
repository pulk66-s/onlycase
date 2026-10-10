import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { COMPANY, LEGAL_PAGES } from "@/lib/legal/company";
import { CONTENT } from "../content";

export function generateStaticParams() {
  return LEGAL_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps<"/legal/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const page = LEGAL_PAGES.find((p) => p.slug === slug);
  return { title: page ? `${page.title} · OnlyCase` : "OnlyCase" };
}

export default function LegalPage({ params }: PageProps<"/legal/[slug]">) {
  return (
    <Suspense fallback={<p className="updated">Chargement…</p>}>
      <LegalDoc params={params} />
    </Suspense>
  );
}

async function LegalDoc({ params }: { params: PageProps<"/legal/[slug]">["params"] }) {
  const { slug } = await params;
  const page = LEGAL_PAGES.find((p) => p.slug === slug);
  if (!page) notFound();
  return (
    <article className="legal-doc">
      <h1>{page.title}</h1>
      <p className="updated">Dernière mise à jour : {COMPANY.updatedAt}</p>
      {CONTENT[page.slug]}
    </article>
  );
}
