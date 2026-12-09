import Link from "next/link";
import { AgeGate } from "@/components/age-gate";
import { Footer } from "@/components/footer";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { getLocale, getT } from "@/i18n/server";
import { localeHref } from "@/lib/public-paths";
import { offeredLocales } from "@/server/locales";

export default async function CreatorsLayout({ children }: LayoutProps<"/[lang]/creators">) {
  const [t, locale, enabled] = await Promise.all([getT(), getLocale(), offeredLocales()]);
  return (
    <AgeGate>
    <div className="legal pub">
      <header className="legal-top">
        <Link href={localeHref(locale, "/")} className="logo">Only<b>Case</b></Link>
        <LocaleSwitcher enabled={enabled} />
        <Link href={localeHref(locale, "/#auth")} className="back">{t("Join the beta")}</Link>
      </header>
      <div className="legal-body">{children}</div>
      <Footer />
    </div>
    </AgeGate>
  );
}
