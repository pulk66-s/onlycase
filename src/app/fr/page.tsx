import type { Metadata } from "next";
import { Home } from "@/components/home";
import { HOME_ALTERNATES, HOME_SEO, OPEN_GRAPH, TWITTER } from "@/lib/site";

const { title, description } = HOME_SEO.fr;

/** French home page: the same entry point as `/`, always in French, so search engines can index the French version. */
export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: "/fr", languages: HOME_ALTERNATES },
  // The French preview image comes from ./opengraph-image.tsx.
  openGraph: { type: OPEN_GRAPH.type, siteName: OPEN_GRAPH.siteName, title, description, url: "/fr", locale: "fr_FR", alternateLocale: ["en_GB"] },
  twitter: { card: TWITTER.card, title, description },
};

export default function Page() {
  return <Home locale="fr" />;
}
