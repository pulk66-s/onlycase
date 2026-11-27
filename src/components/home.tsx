import { cookies } from "next/headers";
import { Suspense } from "react";
import type { Locale } from "@/i18n/config";
import { I18nProvider } from "@/i18n/provider";
import { getLocale } from "@/i18n/server";
import { SESSION_COOKIE } from "@/server/auth";
import { listPublicCreators } from "@/server/public-creators";
import { AgeGate } from "./age-gate";
import { Footer } from "./footer";
import { Landing, type FeaturedCreator } from "./landing";
import { Root } from "./root";

/** Home page entry: the app for members, the sign-in screen and the public presentation for everyone else. */
export function Home({ locale }: { locale: Locale | null }) {
  return (
    <Suspense fallback={<div className="auth-loading" aria-busy="true" />}>
      <Entry locale={locale} />
    </Suspense>
  );
}

/** `locale` forces a language (`/fr`); `null` keeps the visitor's choice (cookie). */
async function Entry({ locale }: { locale: Locale | null }) {
  const signedOut = !(await cookies()).has(SESSION_COOKIE);
  const lang = locale ?? (await getLocale());
  const app = <Root signedOut={signedOut} landing={<><Landing locale={lang} creators={signedOut ? await featured() : []} /><Footer /></>} />;
  // Members (a session cookie) get the app; the age gate only ever concerns visitors.
  const root = signedOut ? <AgeGate>{app}</AgeGate> : app;
  return locale ? <I18nProvider locale={locale}>{root}</I18nProvider> : root;
}

/** Creators linked from the home page, real ones first: the home page must render even if the database is unreachable. */
async function featured(): Promise<FeaturedCreator[]> {
  const all = await listPublicCreators().catch(() => []);
  return [...all].sort((a, b) => Number(a.demo) - Number(b.demo)).slice(0, 6);
}
