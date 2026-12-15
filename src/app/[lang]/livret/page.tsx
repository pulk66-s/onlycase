import type { Metadata } from "next";
import { Livret } from "@/components/livret/livret";
import "@/components/livret/livret.css";
import { getLocale } from "@/i18n/server";

const title = "Livret d'accueil OnlyCase";
const description = "Tout OnlyCase en un coup d'œil : ouvrir des cases, compléter ses collections, échanger, et publier ses propres collections en tant que créateur.";

// Unlisted for now (no link from the app, not in the sitemap): the booklet is French only, while the indexed public pages
// exist in every offered language (src/lib/public-paths.ts).
export const metadata: Metadata = {
  title: { absolute: title },
  description,
  robots: { index: false, follow: true },
  openGraph: { title, description },
};

/**
 * Welcome booklet (`/livret`): the member and creator guides as one visual page, prerendered. A feature still behind a flag
 * carries the "Bientôt" badge, read at request time, which goes away as soon as the flag is switched on.
 */
export default async function LivretPage() {
  return <Livret locale={await getLocale()} />;
}
