"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { LEGAL_PAGES } from "@/lib/legal/company";
import { LocaleSwitcher } from "./locale-switcher";

export type FooterTab = "explore" | "collection" | "studio" | "fairness" | "profile";

const PRODUCT: { tab: FooterTab; label: string }[] = [
  { tab: "explore", label: "Explore draws" },
  { tab: "collection", label: "My collection" },
  { tab: "studio", label: "Creator space" },
  { tab: "fairness", label: "Fairness & verified draws" },
  { tab: "profile", label: "My profile & spending limit" },
];
const LEGAL_SLUGS = ["mentions-legales", "cgu", "cgv", "confidentialite", "cookies", "conditions-createurs"];
const SAFETY_SLUGS = ["jeu-responsable", "signalement"];
const legal = (slugs: string[]) => LEGAL_PAGES.filter((p) => slugs.includes(p.slug));

function Col({ title, children }: { title: string; children: ReactNode }) {
  return (
    <nav className="fcol" aria-label={title}>
      <h3>{title}</h3>
      <ul>{children}</ul>
    </nav>
  );
}

/**
 * Footer. Inside the app, `onNavigate` switches tab without reloading;
 * elsewhere (legal pages), the links lead back to the home page.
 */
export function Footer({ onNavigate }: { onNavigate?: (tab: FooterTab) => void }) {
  return (
    <footer className="footer">
      <div className="footer-in">
        <div className="footer-grid">
          <div className="fbrand">
            <div className="logo">Only<b>Case</b></div>
            <p>Open a case, collect the photo. Creators publish their own collections, set their rarities and prices — every draw is provably fair.</p>
            <ul className="fbadges" aria-label="Our commitments">
              <li><b>18+</b> Adults only</li>
              <li>✓ Verifiable draws</li>
              <li>✓ Spending limits</li>
            </ul>
          </div>

          <Col title="Product">
            {PRODUCT.map((p) => (
              <li key={p.tab}>
                {onNavigate
                  ? <button type="button" className="flink" onClick={() => onNavigate(p.tab)}>{p.label}</button>
                  : <Link className="flink" href="/">{p.label}</Link>}
              </li>
            ))}
          </Col>

          <Col title="Legal">
            {legal(LEGAL_SLUGS).map((p) => <li key={p.slug}><Link className="flink" href={`/legal/${p.slug}`}>{p.title}</Link></li>)}
          </Col>

          <Col title="Help & safety">
            {legal(SAFETY_SLUGS).map((p) => <li key={p.slug}><Link className="flink" href={`/legal/${p.slug}`}>{p.title}</Link></li>)}
            <li className="fhelp">Spending too much? <b>Joueurs Info Service</b> (France)<br /><a className="flink" href="tel:0974751313">09 74 75 13 13</a> · 7 days a week</li>
          </Col>
        </div>

        <div className="footer-bottom">
          <p>© 2026 OnlyCase. All rights reserved.</p>
          <LocaleSwitcher />
          <p className="fnote">Adults-only content. Results are random and photos have no monetary value. Play responsibly.</p>
        </div>
      </div>
    </footer>
  );
}
