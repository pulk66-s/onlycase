import type { Metadata, Viewport } from "next";
import { Geist_Mono, Schibsted_Grotesk } from "next/font/google";
import { Suspense } from "react";
import { LocaleScope } from "@/i18n/server";
import { HOME_SEO, OPEN_GRAPH, SITE_NAME, SITE_URL, TWITTER } from "@/lib/site";
import { themeBootScript } from "@/lib/theme";
import { uiBootScript } from "@/lib/ui-version";
import { UiSwitcherGate } from "@/components/ui-switcher-gate";
import { MediaRecovery } from "@/components/media-recovery";
import "./globals.css";
// Design comparator (work in progress, labelled as such): every version rule is scoped to <html data-ui>, which only the switch sets (moderators only), so V1 renders untouched by default.
import "./ui-versions.css";

// A news-press grotesk rather than the framework default, so the interface has a voice of its own.
const uiSans = Schibsted_Grotesk({
  variable: "--font-ui",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const verification = process.env.BING_SITE_VERIFICATION ? { "msvalidate.01": process.env.BING_SITE_VERIFICATION } : undefined;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  // Pages set `title` to their own name; the brand is appended by the template.
  title: { default: HOME_SEO.en.title, template: `%s · ${SITE_NAME}` },
  description: HOME_SEO.en.description,
  applicationName: SITE_NAME,
  category: "entertainment",
  openGraph: { ...OPEN_GRAPH, title: HOME_SEO.en.title, description: HOME_SEO.en.description, url: "/", locale: "en_GB", alternateLocale: ["fr_FR"] },
  twitter: { ...TWITTER, title: HOME_SEO.en.title, description: HOME_SEO.en.description },
  // Search Console / Bing Webmaster Tools ownership, set on the server when the properties are created.
  verification: { google: process.env.GOOGLE_SITE_VERIFICATION, other: verification },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = { themeColor: "#00aff0" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The theme boot script sets the colour variables and data-theme on <html> before hydration.
    <html
      lang="en"
      className={`${uiSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      {/* A plain inline script (next/script defers it to the runtime): it must run before the first paint. */}
      <head><script dangerouslySetInnerHTML={{ __html: themeBootScript() + `;${uiBootScript()}` }} /></head>
      <body className="min-h-full flex flex-col"><Suspense><LocaleScope>{children}</LocaleScope></Suspense><Suspense><UiSwitcherGate /></Suspense><MediaRecovery /></body>
    </html>
  );
}
