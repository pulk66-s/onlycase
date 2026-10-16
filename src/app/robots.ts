import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

/** Crawlers get the public pages; the API only answers signed-in members and would waste their crawl budget. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
