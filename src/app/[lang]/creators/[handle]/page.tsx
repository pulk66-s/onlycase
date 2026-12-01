import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CreatorProfile, creatorPath } from "@/components/public-creator";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { getLocale, getT } from "@/i18n/server";
import { localeAlternates, ogImage, ogLocales, OPEN_GRAPH, TWITTER } from "@/lib/site";
import { AppError } from "@/server/errors";
import { enabledLocales } from "@/server/locales";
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

export async function generateMetadata({ params }: PageProps<"/[lang]/creators/[handle]">): Promise<Metadata> {
  const c = await load((await params).handle);
  if (!c) return { robots: { index: false } };
  const [t, locale, enabled] = await Promise.all([getT(), getLocale(), enabledLocales()]);
  const title = `${c.displayName} (@${c.handle})`;
  const from = c.fromCents === null ? "" : (c.fromCents / 100).toLocaleString(LOCALE_FORMAT_TAGS[locale], { style: "currency", currency: "EUR" });
  const summary = t("{name} on OnlyCase: {collections}, {photos} to collect. Open their cases from {price}.", {
    name: c.displayName,
    collections: t.plural(c.series.length, { one: "{n} collection", other: "{n} collections" }),
    photos: t.plural(c.photoCount, { one: "{n} photo", other: "{n} photos" }),
    price: from,
  });
  const description = (c.bio ? `${c.bio} · ${summary}` : summary).slice(0, 300);
  const alternates = localeAlternates(locale, creatorPath(c.handle), enabled);
  return {
    title,
    description,
    alternates,
    // Demo creators ("[Bot] …") are there to try the app, not to be found.
    robots: c.demo ? { index: false, follow: true } : undefined,
    openGraph: { ...OPEN_GRAPH, type: "profile", username: c.handle, title, description, url: alternates.canonical, ...ogLocales(locale, enabled) },
    twitter: { ...TWITTER, title, description, images: ogImage(locale) },
  };
}

export default function CreatorPage({ params }: PageProps<"/[lang]/creators/[handle]">) {
  return (
    <Suspense fallback={<p className="note">…</p>}>
      <Profile params={params} />
    </Suspense>
  );
}

async function Profile({ params }: { params: PageProps<"/[lang]/creators/[handle]">["params"] }) {
  const c = await load((await params).handle);
  if (!c) notFound();
  return <CreatorProfile creator={c} locale={await getLocale()} />;
}
