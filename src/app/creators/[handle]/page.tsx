import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CreatorProfile, creatorPath } from "@/components/public-creator";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { getLocale, getT } from "@/i18n/server";
import { OPEN_GRAPH, TWITTER } from "@/lib/site";
import { AppError } from "@/server/errors";
import { getPublicCreator } from "@/server/public-creators";

/** The creator, or null when they have no public page (unknown handle, page switched off, nothing on sale…). */
async function load(handle: string) {
  try {
    return await getPublicCreator(handle);
  } catch (e) {
    if (e instanceof AppError && e.code === "NOT_FOUND") return null;
    throw e;
  }
}

export async function generateMetadata({ params }: PageProps<"/creators/[handle]">): Promise<Metadata> {
  const c = await load((await params).handle);
  if (!c) return { robots: { index: false } };
  const t = await getT();
  const locale = await getLocale();
  const title = `${c.displayName} (@${c.handle})`;
  const from = c.fromCents === null ? "" : (c.fromCents / 100).toLocaleString(LOCALE_FORMAT_TAGS[locale], { style: "currency", currency: "EUR" });
  const summary = t("{name} on OnlyCase: {collections}, {photos} to collect. Open their cases from {price}.", {
    name: c.displayName,
    collections: t(c.series.length === 1 ? "{n} collection" : "{n} collections", { n: c.series.length }),
    photos: t(c.photoCount === 1 ? "{n} photo" : "{n} photos", { n: c.photoCount }),
    price: from,
  });
  const description = (c.bio ? `${c.bio} · ${summary}` : summary).slice(0, 300);
  const path = creatorPath(c.handle);
  return {
    title,
    description,
    alternates: { canonical: path },
    // Demo creators ("[Bot] …") are there to try the app, not to be found.
    robots: c.demo ? { index: false, follow: true } : undefined,
    openGraph: { ...OPEN_GRAPH, type: "profile", username: c.handle, title, description, url: path },
    twitter: { ...TWITTER, title, description },
  };
}

export default function CreatorPage({ params }: PageProps<"/creators/[handle]">) {
  return (
    <Suspense fallback={<p className="note">…</p>}>
      <Profile params={params} />
    </Suspense>
  );
}

async function Profile({ params }: { params: PageProps<"/creators/[handle]">["params"] }) {
  const c = await load((await params).handle);
  if (!c) notFound();
  return <CreatorProfile creator={c} locale={await getLocale()} />;
}
