import Link from "next/link";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { Footer } from "@/components/footer";
import { getT } from "@/i18n/server";
import { LEGAL_PAGES } from "@/lib/legal/company";

export default async function LegalLayout({ children }: LayoutProps<"/legal">) {
  const t = await getT();
  return (
    <div className="legal">
      <header className="legal-top">
        <Link href="/" className="logo">Only<b>Case</b></Link>
        <LocaleSwitcher />
        <Link href="/" className="back">{t("← Back")}</Link>
      </header>
      <div className="legal-body">
        <nav className="legal-nav" aria-label={t("Legal pages")}>
          {LEGAL_PAGES.map((p) => <Link key={p.slug} href={`/legal/${p.slug}`}>{t(p.title)}</Link>)}
        </nav>
        <main>
          <p className="draft">
            {t("Template texts to be reviewed by a lawyer. Fields {todo} must be completed before going live ({file}).", { todo: "\u0000", file: "\u0001" })
              .split(/(\u0000|\u0001)/)
              .map((part, k) => (part === "\u0000" ? <mark key={k} className="todo">{t("[in square brackets]")}</mark> : part === "\u0001" ? <code key={k}>src/lib/legal/company.ts</code> : part))}
          </p>
          {children}
        </main>
      </div>
      <Footer />
    </div>
  );
}
