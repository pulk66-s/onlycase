import Link from "next/link";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { Footer } from "@/components/footer";
import { LEGAL_PAGES } from "@/lib/legal/company";

export default function LegalLayout({ children }: LayoutProps<"/legal">) {
  return (
    <div className="legal">
      <header className="legal-top">
        <Link href="/" className="logo">Only<b>Case</b></Link>
        <LocaleSwitcher />
        <Link href="/" className="back">← Back</Link>
      </header>
      <div className="legal-body">
        <nav className="legal-nav" aria-label="Legal pages">
          {LEGAL_PAGES.map((p) => <Link key={p.slug} href={`/legal/${p.slug}`}>{p.title}</Link>)}
        </nav>
        <main>
          <p className="draft">Template texts to be reviewed by a lawyer. Fields <mark className="todo">[in square brackets]</mark> must be completed before going live (<code>src/lib/legal/company.ts</code>).</p>
          {children}
        </main>
      </div>
      <Footer />
    </div>
  );
}
