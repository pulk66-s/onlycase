import type { Metadata, Viewport } from "next";
import { Geist_Mono, Schibsted_Grotesk } from "next/font/google";
import { notFound } from "next/navigation";
import { lang } from "next/root-params";
import { Suspense } from "react";
import { isLocale, LOCALES } from "@/i18n/config";
import { getLocale, LocaleScope } from "@/i18n/server";
import { homePath, homeSeo, ogImage, ogLocales, OPEN_GRAPH, SITE_NAME, SITE_URL, TWITTER } from "@/lib/site";
import { themeBootScript } from "@/lib/theme";
import { uiBootScript } from "@/lib/ui-version";
import { UiSwitcherGate } from "@/components/ui-switcher-gate";
import { MediaRecovery } from "@/components/media-recovery";
import "../globals.css";
// Design comparator (work in progress, labelled as such): every version rule is scoped to <html data-ui>, which only the switch sets (moderators only), so V1 renders untouched by default.
import "../ui-versions.css";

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

/** Every known language is prerendered; the proxy 404s the prefix of one not on offer (src/proxy.ts). */
export function generateStaticParams() {
  return LOCALES.map((l) => ({ lang: l }));
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const { title, description } = homeSeo(locale);
  return {
    metadataBase: new URL(SITE_URL),
    // Pages set `title` to their own name; the brand is appended by the template.
    title: { default: title, template: `%s · ${SITE_NAME}` },
    description,
    applicationName: SITE_NAME,
    category: "entertainment",
    openGraph: { ...OPEN_GRAPH, title, description, url: homePath(locale), ...ogLocales(locale) },
    twitter: { ...TWITTER, title, description, images: ogImage(locale) },
    // Search Console / Bing Webmaster Tools ownership, set on the server when the properties are created.
    verification: { google: process.env.GOOGLE_SITE_VERIFICATION, other: verification },
    formatDetection: { telephone: false, email: false, address: false },
  };
}

export const viewport: Viewport = { themeColor: "#00aff0" };

/**
 * Root layout of every page. `[lang]` is the page's language: next.config.ts rewrites a bare path to it (`/aide` →
 * `/fr/aide` for a French visitor, src/i18n/rewrites.ts), so `<html lang>` is right from the first byte while each language stays prerendered.
 */
export default async function RootLayout({ children }: LayoutProps<"/[lang]">) {
  const code = await lang();
  if (!isLocale(code)) notFound();
  return (
    // The theme boot script sets the colour variables and data-theme on <html> before hydration.
    <html
      lang={code}
      className={`${uiSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      {/* A plain inline script (next/script defers it to the runtime): it must run before the first paint. */}
      <head><script dangerouslySetInnerHTML={{ __html: themeBootScript() + `;${uiBootScript()}` }} /></head>
      <body className="min-h-full flex flex-col"><Suspense><LocaleScope>{children}</LocaleScope></Suspense><Suspense><UiSwitcherGate /></Suspense><MediaRecovery /></body>
    </html>
  );
}
