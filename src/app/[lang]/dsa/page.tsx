import type { Metadata } from "next";
import { Suspense } from "react";
import { NoticeForm, type NoticeTargetKind } from "@/components/report";
import { getLocale, getT } from "@/i18n/server";
import { COMPANY, legalTextLocale } from "@/lib/legal/company";
import { OPEN_GRAPH, TWITTER } from "@/lib/site";
import { DSA_CONTENT, DSA_TITLE } from "./content";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  const title = t(DSA_TITLE);
  const description = t("How to reach OnlyCase's point of contact and report illegal content, with or without an account.");
  return { title, description, alternates: { canonical: "/dsa" }, openGraph: { ...OPEN_GRAPH, title, description, url: "/dsa" }, twitter: { ...TWITTER, title, description } };
}

const TYPES: readonly NoticeTargetKind[] = ["photo", "series", "creator", "message"];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** DSA page: point of contact, how reports are handled, and the notice form (prefilled by the in-app links: ?type=&id=). */
export default function DsaPage({ searchParams }: PageProps<"/[lang]/dsa">) {
  return (
    <Suspense fallback={<p className="updated">…</p>}>
      <DsaDoc searchParams={searchParams} />
    </Suspense>
  );
}

async function DsaDoc({ searchParams }: { searchParams: PageProps<"/[lang]/dsa">["searchParams"] }) {
  const [t, locale, q] = await Promise.all([getT(), getLocale(), searchParams]);
  const type = one(q.type);
  const id = one(q.id).slice(0, 200);
  const textLocale = legalTextLocale(locale);
  return (
    <article className="legal-doc">
      <h1>{t(DSA_TITLE)}</h1>
      <p className="updated">{t("Last updated: {date}", { date: t(COMPANY.updatedAt) })}</p>
      {textLocale !== locale && (
        <p className="draft legal-fallback" role="note">
          {t("This page is shown in French, the version that prevails. A translation validated by a lawyer is on its way.")}
        </p>
      )}
      {textLocale !== locale ? <div lang={textLocale}>{DSA_CONTENT[textLocale]}</div> : DSA_CONTENT[locale]}
      <h2 id="notice">{t("Report form")}</h2>
      <NoticeForm initial={{ type: TYPES.includes(type as NoticeTargetKind) ? (type as NoticeTargetKind) : null, id, location: one(q.url).slice(0, 500) }} />
    </article>
  );
}
