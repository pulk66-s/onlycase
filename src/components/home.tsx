import { cookies } from "next/headers";
import { io } from "next/cache";
import { Suspense } from "react";
import { getLocale } from "@/i18n/server";
import { SESSION_COOKIE } from "@/server/auth";
import { enabledLocales } from "@/server/locales";
import { listPublicCreators } from "@/server/public-creators";
import { AgeGate } from "./age-gate";
import { Footer } from "./footer";
import { Landing, type FeaturedCreator } from "./landing";
import { Root } from "./root";

/** Home page entry: the app for members, the sign-in screen and the public presentation for everyone else. */
export function Home() {
  return (
    <Suspense fallback={<div className="auth-loading" aria-busy="true" />}>
      <Entry />
    </Suspense>
  );
}

/** In the page's language: `/fr` is always French, `/` is the visitor's language (see src/i18n/rewrites.ts). */
async function Entry() {
  // Rendered per request only: `enabledLocales()` and the age gate read the flags, whose cache reads the clock, which no
  // prerender may do (neither the build's nor the session prefetch's, which has the cookies).
  await io();
  const signedOut = !(await cookies()).has(SESSION_COOKIE);
  const [locale, enabled] = await Promise.all([getLocale(), enabledLocales()]);
  const app = <Root signedOut={signedOut} landing={<><Landing locale={locale} enabled={enabled} creators={signedOut ? await featured() : []} /><Footer /></>} />;
  // Members (a session cookie) get the app; the age gate only ever concerns visitors.
  return signedOut ? <AgeGate>{app}</AgeGate> : app;
}

/** Creators linked from the home page, real ones first: the home page must render even if the database is unreachable. */
async function featured(): Promise<FeaturedCreator[]> {
  const all = await listPublicCreators().catch(() => []);
  return [...all].sort((a, b) => Number(a.demo) - Number(b.demo)).slice(0, 6);
}
