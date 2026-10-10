import Link from "next/link";
import { Footer } from "@/components/footer";
import { LEGAL_PAGES } from "@/lib/legal/company";

export default function LegalLayout({ children }: LayoutProps<"/legal">) {
  return (
    <div className="legal">
      <header className="legal-top">
        <Link href="/" className="logo">Only<b>Case</b></Link>
        <Link href="/" className="back">← Retour</Link>
      </header>
      <div className="legal-body">
        <nav className="legal-nav" aria-label="Pages légales">
          {LEGAL_PAGES.map((p) => <Link key={p.slug} href={`/legal/${p.slug}`}>{p.title}</Link>)}
        </nav>
        <main>
          <p className="draft">Modèle de textes à faire relire par un juriste. Les champs <mark className="todo">[entre crochets]</mark> sont à compléter avant la mise en ligne (<code>src/lib/legal/company.ts</code>).</p>
          {children}
        </main>
      </div>
      <Footer />
    </div>
  );
}
