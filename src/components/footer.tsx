import Link from "next/link";
import { LEGAL_PAGES } from "@/lib/legal/company";

export function Footer() {
  return (
    <footer className="footer">
      <p className="adult"><b>18+</b> Adults-only content. Results are random and photos have no monetary value. Play responsibly.</p>
      <nav aria-label="Legal information">
        {LEGAL_PAGES.map((p) => <Link key={p.slug} href={`/legal/${p.slug}`}>{p.title}</Link>)}
      </nav>
      <p className="copy">© OnlyCase</p>
    </footer>
  );
}
