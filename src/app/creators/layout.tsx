import Link from "next/link";
import { AgeGate } from "@/components/age-gate";
import { Footer } from "@/components/footer";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { getT } from "@/i18n/server";

export default async function CreatorsLayout({ children }: LayoutProps<"/creators">) {
  const t = await getT();
  return (
    <AgeGate>
    <div className="legal pub">
      <header className="legal-top">
        <Link href="/" className="logo">Only<b>Case</b></Link>
        <LocaleSwitcher />
        <Link href="/#auth" className="back">{t("Join the beta")}</Link>
      </header>
      <div className="legal-body">{children}</div>
      <Footer />
    </div>
    </AgeGate>
  );
}
