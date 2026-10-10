import Link from "next/link";
import { LEGAL_PAGES } from "@/lib/legal/company";

export function Footer() {
  return (
    <footer className="footer">
      <p className="adult"><b>18+</b> Contenu réservé aux adultes. Les résultats sont aléatoires, les photos n’ont aucune valeur monétaire. Joue avec modération.</p>
      <nav aria-label="Informations légales">
        {LEGAL_PAGES.map((p) => <Link key={p.slug} href={`/legal/${p.slug}`}>{p.title}</Link>)}
      </nav>
      <p className="copy">© OnlyCase</p>
    </footer>
  );
}
