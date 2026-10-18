import type { Metadata } from "next";
import { HelpView } from "@/components/help";
import { getT } from "@/i18n/server";
import { OPEN_GRAPH, TWITTER } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  const title = t("OnlyCase help guide");
  const description = t("How every OnlyCase feature works, step by step: opening cases, collection, shards, trades, subscriptions, streaks, fairness and the creator studio.");
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: "/aide" },
    openGraph: { ...OPEN_GRAPH, title, description, url: "/aide" },
    twitter: { ...TWITTER, title, description },
  };
}

export default function HelpPage() {
  return <main><HelpView /></main>;
}
