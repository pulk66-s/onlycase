import type { NextConfig } from "next";
import { localeRewrites } from "./src/i18n/rewrites";
import { CSP_REPORT_GROUP, CSP_REPORT_PATH } from "./src/lib/csp-report";

const isDev = process.env.NODE_ENV === "development";

// Everything the app loads is same-origin (fonts are self-hosted by next/font, media come from /api/photos). Inline scripts and
// styles stay allowed because Next injects inline bootstrap scripts and the UI uses style attributes; a nonce would force every
// page into dynamic rendering, which cacheComponents rules out. Dev needs 'unsafe-eval' for React's debugging.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // Where the `report-to` of the report-only strict policy (src/lib/csp.ts, sent by src/proxy.ts on pages) delivers.
  { key: "Reporting-Endpoints", value: `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"` },
];

const nextConfig: NextConfig = {
  // Self-contained server in .next/standalone, used by the Docker image.
  output: "standalone",
  // No `X-Powered-By: Next.js`: it only tells a scanner which exploits to try.
  poweredByHeader: false,
  // One address per page for search engines: www.<domain> answers with a permanent redirect to the bare domain.
  // The link preview images moved under each language (app/[lang]/opengraph-image.tsx, image id "card"): their old
  // addresses, still cached by the sites that unfurled a link, answer with a permanent redirect (308) to the new ones.
  async redirects() {
    return [
      { source: "/:path*", has: [{ type: "host", value: "www\\.(?<domain>.+)" }], destination: "https://:domain/:path*", permanent: true },
      { source: "/opengraph-image", destination: "/en/opengraph-image/card", permanent: true },
      { source: "/fr/opengraph-image", destination: "/fr/opengraph-image/card", permanent: true },
    ];
  },
  // Every page lives under app/[lang]: a bare path (/aide) is served in the visitor's language (cookie, else browser, else
  // English) by these router rewrites, generated from the locale registry (src/i18n/rewrites.ts). Not the proxy: its
  // rewrites leave the process on a server bound to 127.0.0.1, as production's is.
  async rewrites() {
    return { beforeFiles: localeRewrites(), afterFiles: [], fallback: [] };
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  cacheComponents: true,
  partialPrefetching: true,
  // The root layout sits under app/[lang]: app/global-not-found.tsx answers the addresses that match no route.
  experimental: { globalNotFound: true },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
