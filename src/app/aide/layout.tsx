import Link from "next/link";
import { Footer } from "@/components/footer";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { getT } from "@/i18n/server";

export default async function HelpLayout({ children }: LayoutProps<"/aide">) {
  const t = await getT();
  return (
    <div className="legal pub">
      <header className="legal-top">
        <Link href="/" className="logo">Only<b>Case</b></Link>
        <LocaleSwitcher />
        <Link href="/#auth" className="back">{t("Join the beta")}</Link>
      </header>
      <div className="legal-body help-public">{children}</div>
      <Footer />
    </div>
  );
}
