import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { buildSitemap } from "@/lib/sitemap";
import { listPublicCreators } from "@/server/public-creators";

/** Built per request, since creators come and go. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  return buildSitemap(await listPublicCreators());
}
